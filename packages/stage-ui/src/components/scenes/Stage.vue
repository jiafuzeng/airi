<script setup lang="ts">
import type { DuckDBWasmDrizzleDatabase } from '@proj-airi/drizzle-duckdb-wasm'
import type { SpeechProviderWithExtraOptions } from '@xsai-ext/shared-providers'
import type { UnElevenLabsOptions } from 'unspeech'

import type { TextSegmentationItem } from '../../composables/queues'
import type { Emotion } from '../../constants/emotions'
import type { TTSChunkItem } from '../../utils/tts'

import { drizzle } from '@proj-airi/drizzle-duckdb-wasm'
import { getImportUrlBundles } from '@proj-airi/drizzle-duckdb-wasm/bundles/import-url-browser'
import { withBase } from '@proj-airi/stage-shared'
import { ThreeScene, useModelStore } from '@proj-airi/stage-ui-three'
import { useBroadcastChannel } from '@vueuse/core'
// import { createTransformers } from '@xsai-transformers/embed'
// import embedWorkerURL from '@xsai-transformers/embed/worker?worker&url'
// import { embed } from '@xsai/embed'
import { storeToRefs } from 'pinia'
import { onMounted, onUnmounted, ref, watch } from 'vue'

import Live2DScene from './Live2D.vue'

import { useDelayMessageQueue, useEmotionsMessageQueue, usePipelineCharacterSpeechPlaybackQueueStore, usePipelineWorkflowTextSegmentationStore } from '../../composables/queues'
import { llmInferenceEndToken } from '../../constants'
import { EMOTION_EmotionMotionName_value, EMOTION_VRMExpressionName_value, EmotionThinkMotionName } from '../../constants/emotions'
import { useAudioContext, useSpeakingStore } from '../../stores/audio'
import { useChatStore } from '../../stores/chat'
import { useLive2d } from '../../stores/live2d'
import { useSpeechStore } from '../../stores/modules/speech'
import { useProvidersStore } from '../../stores/providers'
import { useSettings } from '../../stores/settings'
import { createQueue } from '../../utils/queue'

withDefaults(defineProps<{
  paused?: boolean
  focusAt: { x: number, y: number }
  xOffset?: number | string
  yOffset?: number | string
  scale?: number
}>(), { paused: false, scale: 1 })

const componentState = defineModel<'pending' | 'loading' | 'mounted'>('state', { default: 'pending' })

const db = ref<DuckDBWasmDrizzleDatabase>()
// const transformersProvider = createTransformers({ embedWorkerURL })

const vrmViewerRef = ref<InstanceType<typeof ThreeScene>>()
const live2dSceneRef = ref<InstanceType<typeof Live2DScene>>()

const textSegmentationStore = usePipelineWorkflowTextSegmentationStore()
const { onTextSegmented, clearHooks: clearTextSegmentationHooks } = textSegmentationStore
const { textSegmentationQueue } = storeToRefs(textSegmentationStore)
// WORKAROUND: clear previous hooks to avoid duplicate calls
//             due to re-mounting of this component when switching routes and stages.
//             We may need to find a way to better orchestrate the lifecycle of the event
//             listeners within specific scopes, e.g., perhaps, addEventListener with
//             group tag, then we can remove them all once, or perhaps, we could implement
//             every non-deterministic onXXX register function to remove registered listeners
//             when the onUnmounted lifecycle hook is called.
//             Another possible approach but not really work for every cases (such as character
//             pipeline here, we may have multiple characters? Or multiple chat instances?, etc.)
//             is to orchestrate the lifecycle of events for specific Character, sub-module like
//             Dreaming procedure, etc. in each entity's own store with all lifecycle contained.
//             We need better pattern (maybe learn from game engine) to power this kind of pipeline/
//             event-driven workflow to avoid unexpected behaviors while maintain flexibility.
clearTextSegmentationHooks()

const characterSpeechPlaybackQueue = usePipelineCharacterSpeechPlaybackQueueStore()
const { connectAudioContext, connectAudioAnalyser, clearAll, onPlaybackStarted, onPlaybackFinished } = characterSpeechPlaybackQueue
const { currentAudioSource, playbackQueue, audioContext: playbackAudioContext } = storeToRefs(characterSpeechPlaybackQueue)

const settingsStore = useSettings()
const { stageModelRenderer, stageViewControlsEnabled, live2dDisableFocus, stageModelSelectedUrl } = storeToRefs(settingsStore)
const { mouthOpenSize } = storeToRefs(useSpeakingStore())
const audioContextStore = useAudioContext()
const { audioContext, calculateVolume } = audioContextStore

// 强制连接 AudioContext 到播放队列
function forceConnectAudioContext() {
  if (!audioContext.value) {
    return false
  }

  connectAudioContext(audioContext.value)

  // 立即验证
  if (playbackAudioContext.value) {
    return true
  }
  else {
    console.error('[Stage] ❌ 连接失败：playbackAudioContext.value 仍然为空')
    return false
  }
}

// 立即尝试连接
if (audioContext.value) {
  forceConnectAudioContext()
}

// 监听 audioContext 的变化，一旦可用就立即连接
watch(audioContext, (newContext) => {
  if (newContext) {
    forceConnectAudioContext()
  }
}, { immediate: true })

// 在 onMounted 中强制连接
onMounted(() => {
  if (audioContext.value) {
    forceConnectAudioContext()
  }
})

const { onBeforeMessageComposed, onBeforeSend, onTokenLiteral, onTokenSpecial, onStreamEnd, onAssistantResponseEnd, clearHooks } = useChatStore()
// WORKAROUND: clear previous hooks to avoid duplicate calls
//             due to re-mounting of this component when switching routes and stages.
//            See the comment above for more details.
clearHooks()

const providersStore = useProvidersStore()
const live2dStore = useLive2d()
const vrmStore = useModelStore()

const showStage = ref(true)

// Caption + Presentation broadcast channels
type CaptionChannelEvent
  = | { type: 'caption-speaker', text: string }
    | { type: 'caption-assistant', text: string }
const { post: postCaptionRaw } = useBroadcastChannel<CaptionChannelEvent, CaptionChannelEvent>({ name: 'airi-caption-overlay' })
const assistantCaption = ref('')

type PresentEvent
  = | { type: 'assistant-reset' }
    | { type: 'assistant-append', text: string }
const { post: postPresentRaw } = useBroadcastChannel<PresentEvent, PresentEvent>({ name: 'airi-chat-present' })

// 安全的 BroadcastChannel 包装函数，处理通道关闭的情况
function postCaption(event: CaptionChannelEvent) {
  try {
    postCaptionRaw(event)
  }
  catch (error) {
    // BroadcastChannel 可能已关闭，忽略错误
    if (error instanceof Error && error.name === 'InvalidStateError') {
      // Channel is closed, ignore
      return
    }
    // 其他错误仍然记录
    console.error('[Stage] postCaption 失败:', error)
  }
}

function postPresent(event: PresentEvent) {
  try {
    postPresentRaw(event)
  }
  catch (error) {
    // BroadcastChannel 可能已关闭，忽略错误
    if (error instanceof Error && error.name === 'InvalidStateError') {
      // Channel is closed, ignore
      return
    }
    // 其他错误仍然记录
    console.error('[Stage] postPresent 失败:', error)
  }
}

// TODO: duplicate calls may happen if this component mounted multiple times
live2dStore.onShouldUpdateView(async () => {
  showStage.value = false
  await settingsStore.updateStageModel()
  setTimeout(() => {
    showStage.value = true
  }, 100)
})

// TODO: duplicate calls may happen if this component mounted multiple times
vrmStore.onShouldUpdateView(async () => {
  showStage.value = false
  await settingsStore.updateStageModel()
  setTimeout(() => {
    showStage.value = true
  }, 100)
})

const audioAnalyser = ref<AnalyserNode>()
const nowSpeaking = ref(false)
const lipSyncStarted = ref(false)

const speechStore = useSpeechStore()
const { ssmlEnabled, activeSpeechProvider, activeSpeechModel, activeSpeechVoice, pitch } = storeToRefs(speechStore)

const { currentMotion } = storeToRefs(useLive2d())

const emotionsQueue = createQueue<Emotion>({
  handlers: [
    async (ctx) => {
      if (stageModelRenderer.value === 'vrm') {
        // console.debug("VRM emotion anime: ", ctx.data)
        const value = EMOTION_VRMExpressionName_value[ctx.data]
        if (!value)
          return

        await vrmViewerRef.value!.setExpression(value)
      }
      else if (stageModelRenderer.value === 'live2d') {
        currentMotion.value = { group: EMOTION_EmotionMotionName_value[ctx.data] }
      }
    },
  ],
})

const emotionMessageContentQueue = useEmotionsMessageQueue(emotionsQueue)
emotionMessageContentQueue.onHandlerEvent('emotion', (emotion) => {
  // Emotion detected
})

const delaysQueue = useDelayMessageQueue()
delaysQueue.onHandlerEvent('delay', (delay) => {
  // Delay detected
})

// Play special token: delay or emotion
function playSpecialToken(special: string) {
  delaysQueue.enqueue(special)
  emotionMessageContentQueue.enqueue(special)
}
onPlaybackFinished(({ special }) => {
  playSpecialToken(special)
})

async function handleSpeechGeneration(ctx: { data: TTSChunkItem }) {
  try {
    if (!activeSpeechProvider.value) {
      console.warn('[TTS] No active speech provider configured')
      return
    }

    if (!activeSpeechVoice.value) {
      console.warn('[TTS] No active speech voice configured')
      return
    }

    const provider = await providersStore.getProviderInstance(activeSpeechProvider.value) as SpeechProviderWithExtraOptions<string, UnElevenLabsOptions>
    if (!provider) {
      console.error('[TTS] Failed to initialize speech provider')
      return
    }

    if (ctx.data.chunk === '' && !ctx.data.special)
      return
    // If special token only and chunk = ""
    if (ctx.data.chunk === '' && ctx.data.special) {
      playSpecialToken(ctx.data.special)
      return
    }

    const providerConfig = providersStore.getProviderConfig(activeSpeechProvider.value)

    // 从 providerConfig.voiceSettings 中获取 speed 和 volume 参数（如果存在）
    const voiceSettings = providerConfig.voiceSettings || {}
    const voiceConfig = {
      ...providerConfig,
      pitch: pitch.value,
      speed: voiceSettings.speed ?? providerConfig.speedFactor ?? 1.0,
      volume: voiceSettings.volume ?? 0,
    }

    const input = ssmlEnabled.value
      ? speechStore.generateSSML(ctx.data.chunk, activeSpeechVoice.value, voiceConfig)
      : ctx.data.chunk

    // 使用 speechStore.speech 方法，它会自动处理 GPT-SoVITS 的特殊 API 格式
    const res = await speechStore.speech(
      provider,
      activeSpeechModel.value,
      input,
      activeSpeechVoice.value.id,
      voiceConfig,
    )

    if (!res || res.byteLength === 0) {
      console.error('[TTS] 返回的音频数据为空')
      return
    }

    // 确保 AudioContext 已初始化
    if (!audioContext.value) {
      try {
        // 创建新的 AudioContext
        const newContext = new AudioContext()
        // 尝试恢复（可能需要用户交互）
        if (newContext.state === 'suspended') {
          await newContext.resume()
        }
        // 更新 store 中的 audioContext
        audioContextStore.audioContext.value = newContext
      }
      catch (error) {
        console.error('[TTS] ❌ 创建 AudioContext 失败:', error)
        return
      }
    }

    // 确保 AudioContext 处于运行状态
    let currentContext = audioContext.value
    if (!currentContext) {
      console.error('[TTS] ❌ AudioContext 仍然不存在')
      return
    }

    if (currentContext.state === 'suspended' || currentContext.state === 'closed') {
      try {
        if (currentContext.state === 'closed') {
          // 如果已关闭，创建新的
          const newContext = new AudioContext()
          audioContextStore.audioContext.value = newContext
          currentContext = newContext
          if (newContext.state === 'suspended') {
            await newContext.resume()
          }
        }
        else {
          await currentContext.resume()
        }
      }
      catch (error) {
        console.error('[TTS] ❌ 恢复 AudioContext 失败:', error)
        return
      }
    }

    // 确保已连接到播放队列（播放 handler 使用播放队列中的 AudioContext）
    if (!playbackAudioContext.value) {
      connectAudioContext(currentContext)
      // 等待连接完成并验证
      await new Promise(resolve => setTimeout(resolve, 50))
      if (!playbackAudioContext.value) {
        console.error('[TTS] ❌ 连接失败，playbackAudioContext 仍然为空')
        return
      }
    }

    // 必须使用播放队列中的 AudioContext（播放 handler 使用的是这个）
    const activeAudioContext = playbackAudioContext.value

    if (!activeAudioContext) {
      console.error('[TTS] ❌ AudioContext 未初始化，无法播放音频')
      return
    }

    if (activeAudioContext.state === 'closed') {
      console.error('[TTS] AudioContext 已关闭，状态:', activeAudioContext.state)
      return
    }

    const audioBuffer = await activeAudioContext.decodeAudioData(res)

    const queueItem = {
      audioBuffer,
      text: ctx.data.chunk || '',
      special: ctx.data.special || null,
    }

    playbackQueue.value.enqueue(queueItem)
  }
  catch (error) {
    console.error('[TTS] Speech generation failed:', error)
    if (error instanceof Error) {
      console.error('[TTS] Error details:', error.message, error.stack)
    }
  }
}

const ttsQueue = createQueue<TTSChunkItem>({
  handlers: [
    handleSpeechGeneration,
  ],
})

onTextSegmented((chunkItem) => {
  ttsQueue.enqueue(chunkItem)
})

function getVolumeWithMinMaxNormalizeWithFrameUpdates() {
  requestAnimationFrame(getVolumeWithMinMaxNormalizeWithFrameUpdates)
  if (!nowSpeaking.value)
    return

  mouthOpenSize.value = calculateVolume(audioAnalyser.value!, 'linear')
}

async function setupLipSync() {
  if (!lipSyncStarted.value) {
    getVolumeWithMinMaxNormalizeWithFrameUpdates()
    // 确保 AudioContext 处于运行状态
    if (audioContext.value.state === 'suspended') {
      try {
        await audioContext.value.resume()
      }
      catch (error) {
        console.error('[Stage] 恢复 AudioContext 失败:', error)
      }
    }
    lipSyncStarted.value = true
  }
}

function setupAnalyser() {
  if (!audioContext.value) {
    return
  }

  if (!audioAnalyser.value) {
    try {
      audioAnalyser.value = audioContext.value.createAnalyser()
      connectAudioAnalyser(audioAnalyser.value)
    }
    catch (error) {
      console.error('[Stage] ❌ 创建 AudioAnalyser 失败:', error)
    }
  }
}

onBeforeMessageComposed(async () => {
  clearAll()

  // 确保 AudioContext 存在后再设置
  if (audioContext.value) {
    setupAnalyser()

    // 确保 AudioContext 在用户交互后处于运行状态
    if (audioContext.value.state === 'suspended') {
      try {
        await audioContext.value.resume()
      }
      catch (error) {
        console.error('[TTS] 恢复 AudioContext 失败:', error)
      }
    }

    await setupLipSync()
  }

  // Reset assistant caption for a new message
  assistantCaption.value = ''
  postCaption({ type: 'caption-assistant', text: '' })
  postPresent({ type: 'assistant-reset' })
})

onBeforeSend(async () => {
  currentMotion.value = { group: EmotionThinkMotionName }
})

onTokenLiteral(async (literal) => {
  // Only push to segmentation; visual presentation happens on playback start
  textSegmentationQueue.value.enqueue({ type: 'literal', value: literal } as TextSegmentationItem)
})

onTokenSpecial(async (special) => {
  // delaysQueue.enqueue(special)
  // emotionMessageContentQueue.enqueue(special)
  // Also push special token to the queue for emotion animation/delay and TTS playback synchronisation
  textSegmentationQueue.value.enqueue({ type: 'special', value: special } as TextSegmentationItem)
})

onStreamEnd(async () => {
  delaysQueue.enqueue(llmInferenceEndToken)
})

onAssistantResponseEnd(async (_message) => {
  // const res = await embed({
  //   ...transformersProvider.embed('Xenova/nomic-embed-text-v1'),
  //   input: message,
  // })

  // await db.value?.execute(`INSERT INTO memory_test (vec) VALUES (${JSON.stringify(res.embedding)});`)
})

onUnmounted(() => {
  lipSyncStarted.value = false
})

onMounted(async () => {
  db.value = drizzle({ connection: { bundles: getImportUrlBundles() } })
  await db.value.execute(`CREATE TABLE memory_test (vec FLOAT[768]);`)
})

function canvasElement() {
  if (stageModelRenderer.value === 'live2d')
    return live2dSceneRef.value?.canvasElement()

  else if (stageModelRenderer.value === 'vrm')
    return vrmViewerRef.value?.canvasElement()
}

defineExpose({
  canvasElement,
})

onPlaybackStarted(({ text }) => {
  assistantCaption.value += ` ${text}`
  postCaption({ type: 'caption-assistant', text: assistantCaption.value })
  postPresent({ type: 'assistant-append', text })
})
</script>

<template>
  <div relative>
    <div h-full w-full>
      <Live2DScene
        v-if="stageModelRenderer === 'live2d' && showStage"
        ref="live2dSceneRef"
        v-model:state="componentState" min-w="50% <lg:full" min-h="100 sm:100" h-full w-full
        flex-1
        :model-src="stageModelSelectedUrl"
        :focus-at="focusAt"
        :mouth-open-size="mouthOpenSize"
        :paused="paused"
        :x-offset="xOffset"
        :y-offset="yOffset"
        :scale="scale"
        :disable-focus-at="live2dDisableFocus"
      />
      <ThreeScene
        v-if="stageModelRenderer === 'vrm' && showStage"
        ref="vrmViewerRef"
        :model-src="stageModelSelectedUrl"
        :idle-animation="withBase('/assets/vrm/animations/idle_loop.vrma')"
        min-w="50% <lg:full" min-h="100 sm:100" h-full w-full flex-1
        :paused="paused"
        :show-axes="stageViewControlsEnabled"
        :current-audio-source="currentAudioSource"
        @error="console.error"
      />
    </div>
  </div>
</template>

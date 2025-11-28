<script setup lang="ts">
import type { TTSInputChunk } from '@proj-airi/stage-ui/utils/tts'
import type { SpeechProviderWithExtraOptions } from '@xsai-ext/shared-providers'

import {
  Alert,
  ErrorContainer,
  RadioCardManySelect,
  RadioCardSimple,
  Skeleton,
  TestDummyMarker,
} from '@proj-airi/stage-ui/components'
import { useSpeechStore } from '@proj-airi/stage-ui/stores/modules/speech'
import { useProvidersStore } from '@proj-airi/stage-ui/stores/providers'
import { createQueue } from '@proj-airi/stage-ui/utils/queue'
import { chunkTTSInput } from '@proj-airi/stage-ui/utils/tts'
import {
  FieldSelect,
  Textarea,
} from '@proj-airi/ui'
import { storeToRefs } from 'pinia'
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'

const providersStore = useProvidersStore()
const { providers } = storeToRefs(providersStore)

const { t } = useI18n()
const speechStore = useSpeechStore()
const { configuredSpeechProvidersMetadata } = storeToRefs(providersStore)
const {
  activeSpeechProvider,
  activeSpeechModel,
  activeSpeechVoice,
  activeSpeechVoiceId,
  pitch,
  isLoadingSpeechProviderVoices,
  supportsModelListing,
  providerModels,
  isLoadingActiveProviderModels,
  activeProviderModelError,
  modelSearchQuery,
  speechProviderError,
  ssmlEnabled,
  availableVoices,
} = storeToRefs(speechStore)

const testText = ref('Hello, my name is AI Assistant')
const isGenerating = ref(false)
const audioUrl = ref('')
const audioPlayer = ref<HTMLAudioElement | null>(null)
const errorMessage = ref('')

// 流式播放相关状态
const currentAudioElement = ref<HTMLAudioElement | null>(null)
const isStreaming = ref(false)
const isPlayingAudio = ref(false) // 跟踪是否有音频正在播放

// 语音参数
const speed = ref(1.0)
const volume = ref(0)

// 保存状态
const isSavingVoiceSettings = ref(false)
const saveVoiceSettingsSuccess = ref(false)

// 保存声线选择设置
async function handleSaveVoiceSelection() {
  isSavingVoiceSettings.value = true
  saveVoiceSettingsSuccess.value = false

  try {
    // 声线选择已经通过 v-model 自动保存到 activeSpeechVoiceId
    // 这里主要是提供视觉反馈
    await new Promise(resolve => setTimeout(resolve, 300))

    saveVoiceSettingsSuccess.value = true
    // 3秒后隐藏成功提示
    setTimeout(() => {
      saveVoiceSettingsSuccess.value = false
    }, 3000)
  }
  catch (error) {
    console.error('保存声线设置失败:', error)
  }
  finally {
    isSavingVoiceSettings.value = false
  }
}

// 获取 GPT-SoVITS 自定义声线配置
const gptSovitsCustomVoices = computed(() => {
  if (activeSpeechProvider.value !== 'gpt-sovits') {
    return []
  }
  const voicePorts = providers.value['gpt-sovits']?.voicePorts as Array<{ name: string, port: string }> | undefined
  if (!voicePorts || !Array.isArray(voicePorts)) {
    return []
  }
  return voicePorts.map(voicePort => ({
    id: voicePort.port, // 使用端口号作为 ID
    name: `${voicePort.name} (端口: ${voicePort.port})`,
    description: `GPT-SoVITS 自定义声线 - ${voicePort.name}`,
    previewURL: undefined,
    provider: 'gpt-sovits',
    languages: [
      { code: 'zh', title: 'Chinese' },
      { code: 'ja', title: 'Japanese' },
      { code: 'en', title: 'English' },
    ],
    compatibleModels: undefined, // 所有模型都兼容
  }))
})

// 计算当前提供商的语音列表（包括自定义声线）
const currentProviderVoices = computed(() => {
  if (!activeSpeechProvider.value) {
    return []
  }
  let standardVoices = availableVoices.value[activeSpeechProvider.value] || []

  // 如果是 GPT-SoVITS，过滤掉"Default Voice"选项
  if (activeSpeechProvider.value === 'gpt-sovits') {
    standardVoices = standardVoices.filter(voice => voice.id !== 'default' && voice.name !== 'Default Voice')
    // 添加自定义声线配置
    return [...standardVoices, ...gptSovitsCustomVoices.value]
  }

  return standardVoices
})

// 计算是否有可用的语音
const hasAvailableVoices = computed(() => {
  return currentProviderVoices.value.length > 0
})

// 样式对象
const scrollbarStyle = { 'scrollbar-width': 'none' } as const

// 计算过滤后的语音列表
const filteredVoices = computed(() => {
  if (!activeSpeechProvider.value || currentProviderVoices.value.length === 0) {
    return []
  }
  // 如果没有选择模型，显示所有声线；如果选择了模型，只显示兼容的声线
  const voices = currentProviderVoices.value.filter((voice) => {
    // 过滤掉"Default Voice"选项
    if (voice.id === 'default' || voice.name === 'Default Voice') {
      return false
    }
    if (!activeSpeechModel.value) {
      return true // 没有选择模型时，显示所有声线
    }
    return !voice.compatibleModels || voice.compatibleModels.includes(activeSpeechModel.value)
  })

  return voices.map(voice => ({
    id: voice.id,
    name: voice.name,
    description: voice.description,
    previewURL: voice.previewURL,
    customizable: false,
  }))
})

// 计算下拉框选项
const voiceSelectOptions = computed(() => {
  return filteredVoices.value.map(voice => ({
    label: voice.name,
    value: voice.id,
  }))
})

// 监听 GPT-SoVITS 声线配置变化，确保下拉框更新
watch(() => providers.value['gpt-sovits']?.voicePorts, () => {
  // 当 GPT-SoVITS 的声线配置变化时，触发重新计算
  // 这会自动更新 currentProviderVoices 和 filteredVoices
}, { deep: true })

// 确保之前配置的声线在下拉框中显示，并设置 activeSpeechVoice
watch([filteredVoices, activeSpeechVoiceId, currentProviderVoices], ([voices, voiceId, allVoices]) => {
  if (voiceId && allVoices.length > 0) {
    // 从所有声线中查找当前选中的声线
    const selectedVoice = allVoices.find(voice => voice.id === voiceId)
    if (selectedVoice) {
      // 确保 activeSpeechVoice 被设置，这样测试功能可以使用
      activeSpeechVoice.value = selectedVoice
    }
  }
  else if (!voiceId) {
    // 如果没有选择声线，清除 activeSpeechVoice
    activeSpeechVoice.value = undefined
  }
}, { immediate: true })

// 监听 activeSpeechVoiceId 变化，确保 activeSpeechVoice 同步更新
watch(activeSpeechVoiceId, (voiceId) => {
  if (voiceId && currentProviderVoices.value.length > 0) {
    const voice = currentProviderVoices.value.find(v => v.id === voiceId)
    if (voice) {
      activeSpeechVoice.value = voice
    }
  }
  else {
    activeSpeechVoice.value = undefined
  }
}, { immediate: true })

// 从配置加载语音参数
watch([() => activeSpeechProvider.value, () => providers.value[activeSpeechProvider.value]], ([providerId, config]) => {
  if (providerId && config?.voiceSettings) {
    speed.value = config.voiceSettings.speed ?? 1.0
    volume.value = config.voiceSettings.volume ?? 0
  }
  else if (!providerId) {
    // 重置为默认值
    speed.value = 1.0
    volume.value = 0
  }
}, { immediate: true })

// 保存语音参数到配置（自动保存）
watch([speed, volume], () => {
  if (activeSpeechProvider.value) {
    if (!providers.value[activeSpeechProvider.value])
      providers.value[activeSpeechProvider.value] = {}
    if (!providers.value[activeSpeechProvider.value].voiceSettings)
      providers.value[activeSpeechProvider.value].voiceSettings = {}
    providers.value[activeSpeechProvider.value].voiceSettings = {
      ...providers.value[activeSpeechProvider.value].voiceSettings,
      speed: speed.value,
      volume: volume.value,
    }
  }
})

// 手动保存语音设置
async function handleSaveVoiceSettings() {
  isSavingVoiceSettings.value = true
  saveVoiceSettingsSuccess.value = false

  try {
    if (activeSpeechProvider.value) {
      if (!providers.value[activeSpeechProvider.value])
        providers.value[activeSpeechProvider.value] = {}
      if (!providers.value[activeSpeechProvider.value].voiceSettings)
        providers.value[activeSpeechProvider.value].voiceSettings = {}

      // 保存所有语音参数
      providers.value[activeSpeechProvider.value].voiceSettings = {
        ...providers.value[activeSpeechProvider.value].voiceSettings,
        pitch: pitch.value,
        speed: speed.value,
        volume: volume.value,
      }

      // 模拟保存延迟，提供视觉反馈
      await new Promise(resolve => setTimeout(resolve, 300))

      saveVoiceSettingsSuccess.value = true
      // 3秒后隐藏成功提示
      setTimeout(() => {
        saveVoiceSettingsSuccess.value = false
      }, 3000)
    }
  }
  catch (error) {
    console.error('保存语音设置失败:', error)
  }
  finally {
    isSavingVoiceSettings.value = false
  }
}

onMounted(async () => {
  await providersStore.loadModelsForConfiguredProviders()
  await speechStore.loadVoicesForProvider(activeSpeechProvider.value)
})

watch(activeSpeechProvider, async () => {
  await providersStore.loadModelsForConfiguredProviders()
  await speechStore.loadVoicesForProvider(activeSpeechProvider.value)
})

// Function to generate speech - 流式播放
async function generateTestSpeech() {
  // 如果正在播放，则停止
  if (isStreaming.value) {
    stopStreaming()
    return
  }

  if (!testText.value.trim()) {
    errorMessage.value = '请输入测试文本'
    return
  }

  if (!activeSpeechProvider.value) {
    errorMessage.value = '请先选择语音服务提供商'
    return
  }

  // 确保 activeSpeechVoice 已设置
  if (!activeSpeechVoice.value && activeSpeechVoiceId.value) {
    const voice = currentProviderVoices.value.find(v => v.id === activeSpeechVoiceId.value)
    if (voice) {
      activeSpeechVoice.value = voice
    }
  }

  if (!activeSpeechVoice.value) {
    errorMessage.value = '请先选择声线'
    return
  }

  isGenerating.value = true
  errorMessage.value = ''

  try {
    // Stop any currently playing audio
    if (audioUrl.value) {
      stopTestAudio()
    }

    console.log('[SpeechTest] 开始流式播放，文本:', `${testText.value.substring(0, 50)}...`)

    // 分割文本
    const chunks = await chunkText(testText.value.trim())

    if (chunks.length === 0) {
      throw new Error('文本分割失败，请检查文本内容')
    }

    console.info('[SpeechTest] 文本分割完成，文本块数量:', chunks.length)

    // 重置状态
    isStreaming.value = true
    isPlayingAudio.value = false // 重置播放状态

    // 遍历所有文本块，按顺序加入队列
    for (const chunk of chunks) {
      if (chunk.text && chunk.text.trim()) {
        console.info('[SpeechTest] 添加文本块到队列:', chunk.text.trim())
        ttsQueue.enqueue(chunk.text.trim())
      }
    }

    // 如果队列为空（没有有效的文本块），立即重置状态
    if (ttsQueue.length() === 0) {
      isStreaming.value = false
      isGenerating.value = false
      isPlayingAudio.value = false
    }
  }
  catch (error) {
    console.error('Error starting streaming:', error)
    errorMessage.value = error instanceof Error ? error.message : '生成语音时发生未知错误'
    isGenerating.value = false
    isStreaming.value = false
  }
}

// 流式播放：处理单个文本块的语音生成和播放
async function handleSpeechGeneration(ctx: { data: string }) {
  try {
    const input = ctx.data

    if (!input || !input.trim()) {
      console.warn('空文本，跳过语音生成')
      return
    }

    console.info('[Streaming] 开始生成语音，文本:', input.trim())

    if (!activeSpeechProvider.value || !activeSpeechVoice.value) {
      console.error('缺少必要的配置')
      return
    }

    // 如果没有选择模型，尝试使用默认模型
    let model = activeSpeechModel.value
    if (!model && activeSpeechProvider.value) {
      const providerMetadata = providersStore.getProviderMetadata(activeSpeechProvider.value)
      const defaultModel = providerMetadata?.defaultOptions?.().model
      if (defaultModel) {
        model = defaultModel as string
      }
      else {
        // GPT-SoVITS 使用固定模型
        if (activeSpeechProvider.value === 'gpt-sovits') {
          model = 'gpt-sovits'
        }
      }
    }

    if (!model) {
      console.error('没有选择模型')
      return
    }

    const provider = await providersStore.getProviderInstance(activeSpeechProvider.value) as SpeechProviderWithExtraOptions<string, any>
    if (!provider) {
      console.error('无法初始化语音服务提供商')
      return
    }

    const providerConfig = providersStore.getProviderConfig(activeSpeechProvider.value)

    // 准备语音参数配置
    const voiceConfig = {
      ...providerConfig,
      pitch: pitch.value,
      speed: speed.value,
      volume: volume.value,
    }

    const inputText = speechStore.supportsSSML && ssmlEnabled.value ? speechStore.generateSSML(input, activeSpeechVoice.value, voiceConfig) : input

    const res = await speechStore.speech(
      provider,
      model,
      inputText,
      activeSpeechVoice.value.id,
      voiceConfig,
    )

    if (!res || res.byteLength === 0) {
      console.warn('返回的音频数据为空')
      return
    }

    console.info('[Streaming] 收到音频数据，大小:', res.byteLength, 'bytes')

    // 确定音频 MIME 类型
    const providerConfigForMime = providersStore.getProviderConfig(activeSpeechProvider.value)
    const mediaType = providerConfigForMime.mediaType || 'wav'
    const mimeType = mediaType === 'wav' ? 'audio/wav' : mediaType === 'ogg' ? 'audio/ogg' : mediaType === 'aac' ? 'audio/aac' : 'audio/wav'

    // 创建音频 Blob
    const blob = new Blob([res], { type: mimeType })
    const audioUrl = URL.createObjectURL(blob)

    // 等待前一个音频播放完成（串行播放）
    if (currentAudioElement.value && !currentAudioElement.value.ended) {
      console.info('[Streaming] 等待前一个音频播放完成...')
      await new Promise<void>((resolve) => {
        const audio = currentAudioElement.value!

        if (audio.ended) {
          resolve()
          return
        }

        const onEnded = () => {
          audio.removeEventListener('ended', onEnded)
          resolve()
        }

        audio.addEventListener('ended', onEnded)

        // 设置超时，避免无限等待
        setTimeout(() => {
          audio.removeEventListener('ended', onEnded)
          resolve()
        }, 30000) // 30秒超时
      })
    }

    // 创建 Audio 元素
    const audio = new Audio(audioUrl)
    audio.preload = 'auto'
    audio.volume = 1.0

    // 保存当前播放的音频
    currentAudioElement.value = audio

    // 设置事件处理
    audio.onplay = () => {
      isPlayingAudio.value = true
      console.info('[Streaming] 音频开始播放')
    }

    audio.onended = () => {
      console.info('[Streaming] 音频播放完成，文本:', ctx.data)
      URL.revokeObjectURL(audioUrl) // 释放 URL

      if (currentAudioElement.value === audio) {
        currentAudioElement.value = null
      }

      // 检查是否所有音频都播放完成（队列为空且没有其他音频正在播放）
      // 需要等待确保这是最后一个音频
      const checkIfAllDone = () => {
        // 如果队列为空且当前音频元素已清空，说明所有音频都播放完成
        if (ttsQueue.length() === 0 && !currentAudioElement.value) {
          isPlayingAudio.value = false
          // 再等待一小段时间确保状态更新
          setTimeout(() => {
            if (ttsQueue.length() === 0 && !currentAudioElement.value) {
              isStreaming.value = false
              isGenerating.value = false
              console.info('[Streaming] 所有音频播放完成')
            }
          }, 200)
        }
      }

      // 立即检查，如果队列还有内容，说明还有音频要播放
      if (ttsQueue.length() > 0) {
        // 还有音频在队列中，继续等待
        return
      }

      // 队列为空，检查是否所有音频都播放完成
      checkIfAllDone()
    }

    audio.onerror = (error) => {
      console.error('[Streaming] 音频播放错误:', error)
      URL.revokeObjectURL(audioUrl) // 释放 URL

      if (currentAudioElement.value === audio) {
        currentAudioElement.value = null
      }

      // 检查是否所有音频都播放完成
      if (ttsQueue.length() === 0 && !currentAudioElement.value) {
        isPlayingAudio.value = false
        setTimeout(() => {
          if (ttsQueue.length() === 0 && !currentAudioElement.value) {
            isStreaming.value = false
            isGenerating.value = false
          }
        }, 200)
      }
    }

    // 等待音频可以播放
    await new Promise<void>((resolve) => {
      if (audio.readyState >= 2) {
        // 已经可以播放
        resolve()
      }
      else {
        // 等待可以播放
        const onCanPlay = () => {
          audio.removeEventListener('canplay', onCanPlay)
          resolve()
        }
        const onError = () => {
          audio.removeEventListener('error', onError)
          resolve() // 即使出错也继续
        }

        audio.addEventListener('canplay', onCanPlay)
        audio.addEventListener('error', onError)
      }
    })

    // 立即播放
    console.info('[Streaming] 开始播放音频，文本:', ctx.data)

    try {
      const playPromise = audio.play()

      if (playPromise !== undefined) {
        await playPromise
        console.info('[Streaming] 音频播放已启动')
      }
    }
    catch (playError: any) {
      console.error('[Streaming] audio.play() 失败:', playError)
      URL.revokeObjectURL(audioUrl) // 释放 URL
      if (currentAudioElement.value === audio) {
        currentAudioElement.value = null
      }
      if (ttsQueue.length() === 0 && !currentAudioElement.value) {
        isPlayingAudio.value = false
        setTimeout(() => {
          if (ttsQueue.length() === 0 && !currentAudioElement.value) {
            isStreaming.value = false
            isGenerating.value = false
          }
        }, 200)
      }
    }
  }
  catch (error) {
    console.error('[Streaming] Speech generation failed:', error)
    errorMessage.value = error instanceof Error ? error.message : '生成语音时发生未知错误'
    if (ttsQueue.length() === 0) {
      isPlayingAudio.value = false
      setTimeout(() => {
        if (!isPlayingAudio.value && ttsQueue.length() === 0) {
          isStreaming.value = false
          isGenerating.value = false
        }
      }, 100)
    }
  }
}

// 创建队列
const ttsQueue = createQueue<string>({ handlers: [handleSpeechGeneration] })

// 文本分割函数
async function chunkText(text: string): Promise<TTSInputChunk[]> {
  const chunks: TTSInputChunk[] = []
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(text))
      controller.close()
    },
  })

  for await (const chunk of chunkTTSInput(stream.getReader(), { boost: 1, minimumWords: 4, maximumWords: 12 })) {
    chunks.push(chunk)
  }

  return chunks
}

// 停止流式播放
function stopStreaming() {
  // 停止当前播放的音频
  if (currentAudioElement.value) {
    currentAudioElement.value.pause()
    currentAudioElement.value.currentTime = 0
    currentAudioElement.value = null
  }

  // 清空队列
  ttsQueue.clear()

  // 重置状态
  isPlayingAudio.value = false
  isStreaming.value = false
  isGenerating.value = false
}

// Function to stop audio playback
function stopTestAudio() {
  // 如果正在流式播放，停止流式播放
  if (isStreaming.value) {
    stopStreaming()
    return
  }

  // 否则停止普通播放
  if (audioPlayer.value) {
    audioPlayer.value.pause()
    audioPlayer.value.currentTime = 0
  }

  if (audioUrl.value) {
    URL.revokeObjectURL(audioUrl.value)
    audioUrl.value = ''
  }
}

// Clean up when component is unmounted
onUnmounted(() => {
  // 停止流式播放
  if (isStreaming.value) {
    stopStreaming()
  }

  // 清理音频 URL
  if (audioUrl.value) {
    URL.revokeObjectURL(audioUrl.value)
  }

  // 清理当前播放的音频元素
  if (currentAudioElement.value) {
    currentAudioElement.value.pause()
    currentAudioElement.value = null
  }
})

function updateCustomVoiceName(value: string | undefined) {
  if (!value) {
    activeSpeechVoice.value = undefined
    return
  }
  activeSpeechVoice.value = {
    id: value,
    name: value,
    description: value,
    previewURL: value,
    languages: [{ code: 'en', title: 'English' }],
    provider: activeSpeechProvider.value,
    gender: 'male',
  }
}

function updateCustomModelName(value: string) {
  activeSpeechModel.value = value
}

// 格式化函数
function formatPitch(value: number): string {
  return `${value}%`
}

function formatSpeed(value: number): string {
  return `${value.toFixed(1)}x`
}

function formatVolume(value: number): string {
  return `${value > 0 ? '+' : ''}${value}%`
}
</script>

<template>
  <div class="flex flex-col gap-6 md:flex-row">
    <div class="h-fit w-full flex flex-col gap-4 rounded-xl bg-neutral-100 p-4 md:w-[40%] dark:bg-[rgba(0,0,0,0.3)]">
      <div>
        <div class="flex flex-col gap-4">
          <div>
            <h2 class="text-lg text-neutral-500 md:text-2xl dark:text-neutral-400">
              {{ t('settings.pages.modules.speech.sections.section.provider-voice-selection.title') }}
            </h2>
            <div class="text-neutral-400 dark:text-neutral-500">
              <span>{{ t('settings.pages.modules.speech.sections.section.provider-voice-selection.description') }}</span>
            </div>
          </div>
          <div class="max-w-full">
            <fieldset
              v-if="configuredSpeechProvidersMetadata.length > 0" class="min-w-0 flex flex-row gap-4 overflow-x-scroll scroll-smooth" :style="scrollbarStyle"
              role="radiogroup"
            >
              <RadioCardSimple
                v-for="metadata in configuredSpeechProvidersMetadata"
                :id="metadata.id"
                :key="metadata.id"
                v-model="activeSpeechProvider"
                name="speech-provider"
                :value="metadata.id"
                :title="metadata.localizedName || 'Unknown'"
                :description="metadata.localizedDescription"
              />
              <RouterLink
                to="/settings/providers#speech"
                class="relative min-w-50 w-fit flex flex-col items-center justify-center border-2 border-neutral-100 rounded-xl border-solid bg-white p-4 transition-all duration-200 ease-in-out dark:border-neutral-900 hover:border-primary-500/30 dark:bg-neutral-900/20 dark:hover:border-primary-400/30"
              >
                <div i-solar:add-circle-line-duotone class="text-2xl text-neutral-500 dark:text-neutral-500" />
                <div
                  class="bg-dotted-neutral-200/80 dark:bg-dotted-neutral-700/50 absolute inset-0 -z-1"
                  style="background-size: 10px 10px; mask-image: linear-gradient(165deg, white 30%, transparent 50%);"
                />
              </RouterLink>
            </fieldset>
            <div v-else>
              <RouterLink
                class="flex items-center gap-3 border-2 border-neutral-200 rounded-lg border-dashed bg-neutral-50 p-4 transition-colors duration-200 ease-in-out dark:border-neutral-800 dark:bg-neutral-800" to="/settings/providers"
              >
                <div i-solar:warning-circle-line-duotone class="text-2xl text-amber-500 dark:text-amber-400" />
                <div class="flex flex-col">
                  <span class="font-medium">No Speech Providers Configured</span>
                  <span class="text-sm text-neutral-400 dark:text-neutral-500">Click here to set up your speech
                    providers</span>
                </div>
                <div i-solar:arrow-right-line-duotone class="ml-auto text-xl text-neutral-400 dark:text-neutral-500" />
              </RouterLink>
            </div>
          </div>
        </div>
        <div>
          <!-- Model selection section -->
          <div v-if="activeSpeechProvider && supportsModelListing">
            <div class="flex flex-col gap-4">
              <div>
                <h2 class="text-lg md:text-2xl">
                  {{ t('settings.pages.modules.consciousness.sections.section.provider-model-selection.title') }}
                </h2>
                <div class="text-neutral-400 dark:text-neutral-400">
                  <span>{{ t('settings.pages.modules.consciousness.sections.section.provider-model-selection.subtitle') }}</span>
                </div>
              </div>

              <!-- Loading state -->
              <div v-if="isLoadingActiveProviderModels" class="flex items-center justify-center py-4">
                <div class="mr-2 animate-spin">
                  <div i-solar:spinner-line-duotone class="text-xl" />
                </div>
                <span>{{ t('settings.pages.modules.consciousness.sections.section.provider-model-selection.loading') }}</span>
              </div>

              <!-- Error state -->
              <ErrorContainer
                v-else-if="activeProviderModelError"
                :title="t('settings.pages.modules.consciousness.sections.section.provider-model-selection.error')"
                :error="activeProviderModelError"
              />

              <!-- No models available -->
              <Alert v-else-if="providerModels.length === 0 && !isLoadingActiveProviderModels" type="warning">
                <template #title>
                  {{ t('settings.pages.modules.consciousness.sections.section.provider-model-selection.no_models') }}
                </template>
                <template #content>
                  {{ t('settings.pages.modules.consciousness.sections.section.provider-model-selection.no_models_description') }}
                </template>
              </Alert>

              <!-- Using the new RadioCardManySelect component -->
              <template v-else-if="providerModels.length > 0">
                <RadioCardManySelect
                  v-model="activeSpeechModel"
                  v-model:search-query="modelSearchQuery"
                  :items="providerModels"
                  :searchable="true"
                  :search-placeholder="t('settings.pages.modules.consciousness.sections.section.provider-model-selection.search_placeholder')"
                  :search-no-results-title="t('settings.pages.modules.consciousness.sections.section.provider-model-selection.no_search_results')"
                  :search-no-results-description="t('settings.pages.modules.consciousness.sections.section.provider-model-selection.no_search_results_description', { query: modelSearchQuery })"
                  :search-results-text="t('settings.pages.modules.consciousness.sections.section.provider-model-selection.search_results', { count: '{count}', total: '{total}' })"
                  :custom-input-placeholder="t('settings.pages.modules.consciousness.sections.section.provider-model-selection.custom_model_placeholder')"
                  :expand-button-text="t('settings.pages.modules.consciousness.sections.section.provider-model-selection.expand')"
                  :collapse-button-text="t('settings.pages.modules.consciousness.sections.section.provider-model-selection.collapse')"
                  @update:custom-value="updateCustomModelName"
                />
              </template>
            </div>
          </div>
        </div>
      </div>

      <!-- Voice Selection Section -->
      <div v-if="activeSpeechProvider">
        <div class="flex flex-col gap-4">
          <div>
            <h2 class="text-lg text-neutral-500 md:text-2xl dark:text-neutral-400">
              {{ t('settings.pages.modules.speech.sections.section.voice-configuration.title', 'Voice Selection') }}
            </h2>
            <div class="text-neutral-400 dark:text-neutral-500">
              <span>{{ t('settings.pages.modules.speech.sections.section.voice-configuration.description', 'Select a voice for your AI assistant') }}</span>
            </div>
          </div>

          <!-- Loading state -->
          <div v-if="isLoadingSpeechProviderVoices">
            <div class="flex flex-col gap-4">
              <Skeleton class="w-full rounded-lg p-2.5 text-sm">
                <div class="h-1lh" />
              </Skeleton>
              <div class="flex flex-row gap-4">
                <Skeleton class="w-full rounded-lg p-4 text-sm">
                  <div class="h-1lh" />
                </Skeleton>
                <Skeleton class="w-full rounded-lg p-4 text-sm">
                  <div class="h-1lh" />
                </Skeleton>
                <Skeleton class="w-full rounded-lg p-4 text-sm">
                  <div class="h-1lh" />
                </Skeleton>
              </div>
              <Skeleton class="w-full rounded-lg p-3 text-sm">
                <div class="h-1lh" />
              </Skeleton>
            </div>
          </div>

          <!-- Voice selection -->
          <div
            v-else-if="activeSpeechProvider && hasAvailableVoices"
            class="space-y-4"
          >
            <!-- Voice Selection Dropdown -->
            <div v-if="filteredVoices.length > 0" class="space-y-4">
              <FieldSelect
                v-model="activeSpeechVoiceId"
                :label="t('settings.pages.modules.speech.sections.section.voice-configuration.select_voice', 'Select Voice')"
                :description="t('settings.pages.modules.speech.sections.section.voice-configuration.select_voice_description', 'Choose a voice from the list')"
                :options="voiceSelectOptions"
                :placeholder="activeSpeechVoiceId && activeSpeechVoice ? activeSpeechVoice.name : t('settings.pages.modules.speech.sections.section.provider-voice-selection.search_voices_placeholder', 'Select a voice...')"
                layout="vertical"
              />

              <!-- Save Button -->
              <div class="flex flex-col gap-2">
                <button
                  class="border-2 border-primary-300 rounded-lg border-solid bg-primary-500 px-6 py-3 text-sm text-white font-medium transition-all duration-250 ease-in-out dark:border-primary-800 dark:bg-primary-600 hover:bg-primary-600 dark:hover:bg-primary-700"
                  :disabled="isSavingVoiceSettings"
                  :class="{ 'opacity-50 cursor-not-allowed': isSavingVoiceSettings }"
                  @click="handleSaveVoiceSelection"
                >
                  <div class="flex flex-row items-center justify-center gap-2">
                    <div v-if="isSavingVoiceSettings" i-solar:loading-circle-bold-duotone animate-spin />
                    <div v-else-if="saveVoiceSettingsSuccess" i-solar:check-circle-bold-duotone />
                    <div v-else i-solar:diskette-bold-duotone />
                    <span>{{ isSavingVoiceSettings ? t('settings.pages.modules.speech.sections.section.voice-configuration.saving', 'Saving...') : saveVoiceSettingsSuccess ? t('settings.pages.modules.speech.sections.section.voice-configuration.saved', 'Saved') : t('settings.pages.modules.speech.sections.section.voice-configuration.save', 'Save Voice Settings') }}</span>
                  </div>
                </button>
                <Transition name="fade">
                  <div
                    v-if="saveVoiceSettingsSuccess"
                    class="flex flex-row items-center gap-1 text-xs text-green-600 dark:text-green-400"
                  >
                    <div i-solar:check-circle-bold-duotone />
                    <span>{{ t('settings.pages.modules.speech.sections.section.voice-configuration.saved_success', 'Voice settings saved successfully') }}</span>
                  </div>
                </Transition>
              </div>
            </div>
            <Alert
              v-else
              type="info"
              icon="i-solar:info-circle-line-duotone"
            >
              <template #title>
                {{ t('settings.pages.modules.speech.sections.section.provider-voice-selection.no_voices', 'No voices available') }}
              </template>
              <template #content>
                {{ t('settings.pages.modules.speech.sections.section.provider-voice-selection.no_voices_description', 'Please select a model first, or check if there are compatible voices for the selected model.') }}
              </template>
            </Alert>
          </div>

          <ErrorContainer
            v-else-if="speechProviderError"
            class="mb-2"
            title="Error loading voices"
            :error="speechProviderError"
          />

          <!-- No voices available -->
          <Alert
            v-else
            type="warning"
            icon="i-solar:info-circle-line-duotone"
            class="mb-2"
          >
            <template #title>
              {{ t('settings.pages.modules.speech.sections.section.provider-voice-selection.no_voices') }}
            </template>
            <template #content>
              {{ t('settings.pages.modules.speech.sections.section.provider-voice-selection.no_voices_description') }}.
              {{ t('settings.pages.modules.speech.sections.section.provider-voice-selection.no_voices_hint') }}
            </template>
          </Alert>
        </div>
      </div>
    </div>

    <div class="w-full flex flex-col gap-6 md:w-[60%]">
      <div class="w-full rounded-xl">
        <h2 class="mb-4 w-full text-lg text-neutral-500 md:text-2xl dark:text-neutral-400">
          <div class="inline-flex items-center gap-4">
            <TestDummyMarker />
            <div>
              {{ t('settings.pages.providers.provider.elevenlabs.playground.title') }}
            </div>
          </div>
        </h2>
        <div class="flex flex-col gap-4">
          <Textarea
            v-model="testText" class="h-24 w-full"
            :placeholder="t('settings.pages.providers.provider.elevenlabs.playground.fields.field.input.placeholder')"
          />

          <div class="flex flex-row gap-4">
            <button
              class="border-2 border-neutral-800 rounded-lg border-solid bg-neutral-700 px-4 py-2 text-sm text-neutral-100 transition-[border] duration-250 ease-in-out dark:border-neutral-200 dark:bg-neutral-300 dark:text-neutral-900"
              :disabled="!testText.trim() || !activeSpeechVoice || isStreaming || isGenerating || isPlayingAudio"
              :class="{ 'opacity-50 cursor-not-allowed': !testText.trim() || !activeSpeechVoice || isStreaming || isGenerating || isPlayingAudio }"
              @click="generateTestSpeech"
            >
              <div class="flex flex-row items-center gap-2">
                <div v-if="isStreaming || isGenerating || isPlayingAudio" i-solar:loading-circle-bold-duotone animate-spin />
                <div v-else i-solar:play-circle-bold-duotone />
                <span>{{ isStreaming || isGenerating || isPlayingAudio ? '生成中...' : t('settings.pages.providers.provider.elevenlabs.playground.buttons.button.test-voice.label') }}</span>
              </div>
            </button>
          </div>

          <!-- Error message display - 只在非流式播放时显示 -->
          <Transition name="fade">
            <div
              v-if="errorMessage && !isStreaming && !isGenerating"
              class="mt-2 text-sm text-red-500 dark:text-red-400"
            >
              {{ errorMessage }}
            </div>
          </Transition>
        </div>
      </div>
    </div>
  </div>

  <div
    v-motion
    class="pointer-events-none fixed bottom-0 right--5 z--1 size-60 flex items-center justify-center text-neutral-200/50 dark:text-neutral-600/20"
    style="top: calc(100dvh - 15rem)"
    :initial="{ scale: 0.9, opacity: 0, x: 20 }"
    :enter="{ scale: 1, opacity: 1, x: 0 }"
    :duration="500"
  >
    <div class="text-[60px]" i-solar:user-speak-rounded-bold-duotone />
  </div>
</template>

<route lang="yaml">
meta:
  layout: settings
  stageTransition:
    name: slide
</route>

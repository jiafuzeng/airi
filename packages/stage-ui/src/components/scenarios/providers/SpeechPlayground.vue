<script setup lang="ts">
import type { VoiceInfo } from '../../../stores/providers'
import type { TTSInputChunk } from '../../../utils/tts'

import { FieldCheckbox, FieldSelect } from '@proj-airi/ui'
import { computed, nextTick, onUnmounted, ref, Transition, watch, withDefaults } from 'vue'
import { useI18n } from 'vue-i18n'

import { createQueue } from '../../../utils/queue'
import { chunkTTSInput } from '../../../utils/tts'
import { TestDummyMarker } from '../../gadgets'

const props = withDefaults(defineProps<{
  // Input fields
  defaultText?: string
  availableVoices: VoiceInfo[]

  // Provider-specific handlers (provided from parent)
  generateSpeech: (input: string, voice: string, useSSML: boolean) => Promise<ArrayBuffer>

  // Current state
  apiKeyConfigured?: boolean
  
  // Hide SSML option (only support plain text input)
  hideSSML?: boolean
}>(), {
  hideSSML: false,
})

const { t } = useI18n()

// Computed property for hideSSML to ensure reactivity
// Always hide SSML when hideSSML prop is true, or when prop is not provided (default behavior)
const hideSSML = computed(() => {
  const shouldHide = props.hideSSML ?? false
  // Force hide if prop is explicitly true
  if (props.hideSSML === true) {
    return true
  }
  return shouldHide
})

// Playground state
const testText = ref(props.defaultText || 'Hello! This is a test of the voice synthesis.')
const isGenerating = ref(false)
const audioUrl = ref('')
const errorMessage = ref('')
const audioPlayer = ref<HTMLAudioElement | null>(null)
const useSSML = ref(false)
const ssmlText = ref('')
const selectedVoice = ref('')

// Ensure useSSML is always false when hideSSML is true
watch(hideSSML, (hide) => {
  if (hide) {
    useSSML.value = false
  }
}, { immediate: true })

// 流式播放相关状态
const ttsInputChunks = ref<TTSInputChunk[]>([])
const currentAudioElement = ref<HTMLAudioElement | null>(null)
const isStreaming = ref(false)

// 音频播放进度相关
const currentTime = ref(0)
const duration = ref(0)
const isPlaying = ref(false)
const showGenerationComplete = ref(false)

// Watch for changes in available voices
watch(
  () => props.availableVoices,
  (newVoices) => {
    if (newVoices.length > 0 && !selectedVoice.value) {
      selectedVoice.value = newVoices[0]?.id || ''
    }
  },
  { immediate: true },
)

const voiceOptions = computed(() => {
  return props.availableVoices.map(voice => ({
    value: voice.id,
    label: voice.name,
  }))
})

// 流式播放：处理单个文本块的语音生成和播放
async function handleSpeechGeneration(ctx: { data: string }) {
  try {
    const input = ctx.data

    if (!input || !input.trim()) {
      console.warn('空文本，跳过语音生成')
      return
    }

    console.info('[Streaming] 开始生成语音，文本:', input.trim())

    const res = await props.generateSpeech(input, selectedVoice.value, useSSML.value)

    if (!res || res.byteLength === 0) {
      console.warn('返回的音频数据为空')
      return
    }

    console.info('[Streaming] 收到音频数据，大小:', res.byteLength, 'bytes')

    // 创建音频 Blob
    const blob = new Blob([res], { type: 'audio/wav' })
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
    audio.onended = () => {
      console.info('[Streaming] 音频播放完成，文本:', ctx.data)
      URL.revokeObjectURL(audioUrl) // 释放 URL

      if (currentAudioElement.value === audio) {
        currentAudioElement.value = null
      }

      // 检查是否所有音频都播放完成
      if (ttsQueue.length() === 0) {
        isStreaming.value = false
        isGenerating.value = false
        console.info('[Streaming] 所有音频播放完成')
      }
    }

    audio.onerror = (error) => {
      console.error('[Streaming] 音频播放错误:', error)
      URL.revokeObjectURL(audioUrl) // 释放 URL

      if (currentAudioElement.value === audio) {
        currentAudioElement.value = null
      }

      // 检查是否所有音频都播放完成
      if (ttsQueue.length() === 0) {
        isStreaming.value = false
        isGenerating.value = false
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
      if (ttsQueue.length() === 0) {
        isStreaming.value = false
        isGenerating.value = false
      }
    }
  }
  catch (error) {
    console.error('[Streaming] Speech generation failed:', error)
    if (ttsQueue.length() === 0) {
      isStreaming.value = false
      isGenerating.value = false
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

// Function to generate speech - 流式播放
async function handleGenerateTestSpeech() {
  // If hideSSML is true, only check testText, otherwise check both
    const shouldUseSSML = !hideSSML.value && useSSML.value
  if ((!testText.value.trim() && !shouldUseSSML) || (shouldUseSSML && !ssmlText.value.trim()) || !selectedVoice.value)
    return

  // 如果正在播放，则停止
  if (isStreaming.value) {
    stopStreaming()
    return
  }

  isGenerating.value = true
  errorMessage.value = ''

  try {
    // Stop any currently playing audio
    if (currentAudioElement.value) {
      currentAudioElement.value.pause()
      currentAudioElement.value.currentTime = 0
      currentAudioElement.value = null
    }

    const input = (!hideSSML.value && useSSML.value) ? ssmlText.value : testText.value

    console.log('[SpeechPlayground] 开始流式播放，文本:', `${input.substring(0, 50)}...`)

    // 分割文本
    const chunks = await chunkText(input.trim())

    if (chunks.length === 0) {
      throw new Error('文本分割失败，请检查文本内容')
    }

    console.info('[SpeechPlayground] 文本分割完成，文本块数量:', chunks.length)

    // 重置状态
    isStreaming.value = true

    // 遍历所有文本块，按顺序加入队列
    for (const chunk of chunks) {
      if (chunk.text && chunk.text.trim()) {
        console.info('[SpeechPlayground] 添加文本块到队列:', chunk.text.trim())
        ttsQueue.enqueue(chunk.text.trim())
      }
    }
  }
  catch (error) {
    console.error('Error starting streaming:', error)
    errorMessage.value = error instanceof Error ? error.message : 'An unknown error occurred'
    isGenerating.value = false
    isStreaming.value = false
  }
}

// 停止流式播放
function stopStreaming() {
  isStreaming.value = false
  isGenerating.value = false

  // 停止当前播放的音频
  if (currentAudioElement.value) {
    try {
      currentAudioElement.value.pause()
      currentAudioElement.value.currentTime = 0
    }
    catch (error) {
      // 忽略错误
    }
    currentAudioElement.value = null
  }

  // 清空队列
  ttsQueue.clear()
}

// 设置音频事件监听器
function setupAudioListeners() {
  if (!audioPlayer.value)
    return

  // 更新播放进度
  audioPlayer.value.addEventListener('timeupdate', () => {
    if (audioPlayer.value) {
      currentTime.value = audioPlayer.value.currentTime
      duration.value = audioPlayer.value.duration || 0
    }
  })

  // 监听播放状态
  audioPlayer.value.addEventListener('play', () => {
    isPlaying.value = true
  })

  audioPlayer.value.addEventListener('pause', () => {
    isPlaying.value = false
  })

  audioPlayer.value.addEventListener('ended', () => {
    isPlaying.value = false
    currentTime.value = 0
  })

  // 监听时长变化
  audioPlayer.value.addEventListener('loadedmetadata', () => {
    if (audioPlayer.value) {
      duration.value = audioPlayer.value.duration || 0
    }
  })
}

// 格式化时间（秒转换为 mm:ss）
function formatTime(seconds: number): string {
  if (!isFinite(seconds) || isNaN(seconds))
    return '0:00'
  const mins = Math.floor(seconds / 60)
  const secs = Math.floor(seconds % 60)
  return `${mins}:${secs.toString().padStart(2, '0')}`
}

// 处理进度条点击
function handleProgressClick(event: MouseEvent) {
  if (!audioPlayer.value || !duration.value)
    return

  const progressBar = event.currentTarget as HTMLElement
  const rect = progressBar.getBoundingClientRect()
  const clickX = event.clientX - rect.left
  const percentage = clickX / rect.width
  const newTime = percentage * duration.value

  audioPlayer.value.currentTime = newTime
  currentTime.value = newTime
}

// Function to stop audio playback
function stopTestAudio() {
  // 如果正在流式播放，停止流式播放
  if (isStreaming.value) {
    stopStreaming()
  }

  if (audioPlayer.value) {
    audioPlayer.value.pause()
    audioPlayer.value.currentTime = 0
    currentTime.value = 0
    isPlaying.value = false
  }

  // Clean up the object URL to prevent memory leaks
  if (audioUrl.value) {
    URL.revokeObjectURL(audioUrl.value)
    audioUrl.value = ''
  }
}

// Clean up when component is unmounted
onUnmounted(() => {
  if (audioUrl.value) {
    URL.revokeObjectURL(audioUrl.value)
  }
})

// Expose public methods and state
defineExpose({
  testText,
  ssmlText,
  useSSML,
  selectedVoice,
  isGenerating,
  audioUrl,
  errorMessage,
  audioPlayer,
  generateTestSpeech: handleGenerateTestSpeech,
  stopTestAudio,
})
</script>

<template>
  <div w-full rounded-xl>
    <h2 class="mb-4 text-lg text-neutral-500 md:text-2xl dark:text-neutral-400" w-full>
      <div class="inline-flex items-center gap-4">
        <TestDummyMarker />
        <div>
          {{ t('settings.pages.providers.provider.elevenlabs.playground.title') }}
        </div>
      </div>
    </h2>
    <div flex="~ col gap-4">
      <!-- SSML option removed - only plain text input is supported -->
      <textarea
        v-model="testText"
        :placeholder="t('settings.pages.providers.provider.elevenlabs.playground.fields.field.input.placeholder')"
        border="neutral-100 dark:neutral-800 solid 2 focus:neutral-200 dark:focus:neutral-700"
        transition="all duration-250 ease-in-out"
        bg="neutral-100 dark:neutral-800 focus:neutral-50 dark:focus:neutral-900"
        h-24 w-full rounded-lg px-3 py-2 text-sm outline-none
      />

      <FieldSelect
        v-model="selectedVoice"
        class="[&>div]:grid [&>div]:grid-cols-[4fr_2fr]"
        :options="voiceOptions"
        :label="t('settings.pages.providers.provider.elevenlabs.playground.fields.field.voice.label')"
        :description="t('settings.pages.providers.provider.elevenlabs.playground.fields.field.voice.description')"
        layout="horizontal"
      />

      <!-- Playground actions -->
      <div flex="~ row" gap-4>
        <button
          border="neutral-800 dark:neutral-200 solid 2" transition="border duration-250 ease-in-out"
          rounded-lg px-4 text="neutral-100 dark:neutral-900" py-2 text-sm
          :disabled="(isGenerating || isStreaming) || (!testText.trim() && !useSSML) || (useSSML && !ssmlText.trim() && !hideSSML) || !selectedVoice || !apiKeyConfigured"
          :class="{ 'opacity-50 cursor-not-allowed': (isGenerating || isStreaming) || (!testText.trim() && !useSSML) || (useSSML && !ssmlText.trim() && !hideSSML) || !selectedVoice || !apiKeyConfigured }"
          bg="neutral-700 dark:neutral-300" @click="handleGenerateTestSpeech"
        >
          <div flex="~ row" items-center gap-2>
            <div
              :class="{
                'i-solar:play-circle-bold-duotone': !isGenerating && !isStreaming,
                'i-svg-spinners:3-dots-fade': isGenerating || isStreaming,
              }"
            />
            <span>{{ (isGenerating || isStreaming) ? '播放中...' : '测试声音' }}</span>
          </div>
        </button>
      </div>

      <!-- 生成完成提示 -->
      <Transition name="fade">
        <div
          v-if="showGenerationComplete"
          class="mt-2 flex items-center gap-2 border-2 border-green-500/50 rounded-lg bg-green-50 p-3 text-green-700 shadow-lg dark:bg-green-900/20 dark:text-green-300"
          style="z-index: 1000;"
        >
          <div i-solar:check-circle-bold-duotone class="flex-shrink-0 text-lg text-green-500 dark:text-green-400" />
          <span class="text-sm font-medium">✓ 音频生成完成</span>
        </div>
      </Transition>

      <!-- 音频播放进度条 -->
      <div v-if="audioUrl" class="mt-2 w-full">
        <audio ref="audioPlayer" :src="audioUrl" class="hidden" />

        <!-- 自定义进度条 -->
        <div class="flex items-center gap-3">
          <!-- 播放/暂停按钮 -->
          <button
            v-if="audioUrl"
            class="flex-shrink-0 rounded-lg bg-neutral-700 p-2 text-neutral-100 transition-colors dark:bg-neutral-300 hover:bg-neutral-600 dark:text-neutral-900 dark:hover:bg-neutral-400"
            @click="audioPlayer?.paused ? audioPlayer?.play() : audioPlayer?.pause()"
          >
            <div
              :class="{
                'i-solar:pause-circle-bold-duotone': isPlaying,
                'i-solar:play-circle-bold-duotone': !isPlaying,
              }"
              class="text-lg"
            />
          </button>

          <!-- 时间显示 -->
          <div class="min-w-[80px] flex-shrink-0 text-xs text-neutral-500 font-mono dark:text-neutral-400">
            {{ formatTime(currentTime) }} / {{ formatTime(duration) }}
          </div>

          <!-- 进度条 -->
          <div
            class="relative h-2 flex-1 cursor-pointer overflow-hidden rounded-full bg-neutral-200 dark:bg-neutral-700"
            @click="handleProgressClick"
          >
            <div
              class="h-full rounded-full bg-primary-500 transition-all duration-100 dark:bg-primary-400"
              :style="{ width: `${duration > 0 ? (currentTime / duration) * 100 : 0}%` }"
            />
            <!-- 进度条拖拽点 -->
            <div
              v-if="duration > 0"
              class="absolute top-1/2 h-3 w-3 rounded-full bg-primary-500 shadow-md transition-all -translate-y-1/2 dark:bg-primary-400"
              :style="{ left: `calc(${(currentTime / duration) * 100}% - 6px)` }"
            />
          </div>
        </div>
      </div>
    </div>
    <!-- Slot for additional provider-specific UI in the playground -->
    <slot />
  </div>
</template>

<style scoped>
.fade-enter-active,
.fade-leave-active {
  transition: opacity 0.3s ease, transform 0.3s ease;
}

.fade-enter-from {
  opacity: 0;
  transform: translateY(-10px);
}

.fade-leave-to {
  opacity: 0;
  transform: translateY(-10px);
}
</style>

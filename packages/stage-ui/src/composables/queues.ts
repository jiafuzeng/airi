import type { Emotion } from '../constants/emotions'
import type { UseQueueReturn } from '../utils/queue'
import type { TTSChunkItem } from '../utils/tts'

import { sleep } from '@moeru/std'
import { invoke } from '@vueuse/core'
import { defineStore } from 'pinia'
import { ref, shallowRef } from 'vue'

import { EMOTION_VALUES } from '../constants/emotions'
import { createQueue } from '../utils/queue'
import { createControllableStream } from '../utils/stream'
import { chunkEmitter, TTS_SPECIAL_TOKEN } from '../utils/tts'

export interface TextSegmentationItem {
  type: 'literal' | 'special'
  value: string
}

export function useEmotionsMessageQueue(emotionsQueue: UseQueueReturn<Emotion>) {
  function splitEmotion(content: string) {
    for (const emotion of EMOTION_VALUES) {
      // doesn't include the emotion, continue
      if (!content.includes(emotion))
        continue

      return {
        ok: true,
        emotion: emotion as Emotion,
      }
    }

    return {
      ok: false,
      emotion: '' as Emotion,
    }
  }

  return createQueue<string>({
    handlers: [
      async (ctx) => {
        // if the message is an emotion, push the last content to the message queue
        if (EMOTION_VALUES.includes(ctx.data as Emotion)) {
          ctx.emit('emotion', ctx.data as Emotion)
          emotionsQueue.enqueue(ctx.data as Emotion)
          return
        }

        // otherwise we should process the message to find the emotions
        {
        // iterate through the message to find the emotions
          const { ok, emotion } = splitEmotion(ctx.data)
          if (ok) {
            ctx.emit('emotion', emotion)
            emotionsQueue.enqueue(emotion)
          }
        }
      },
    ],
  })
}

export function useDelayMessageQueue() {
  function splitDelays(content: string) {
    // doesn't include the delay, continue
    if (!(/<\|DELAY:\d+\|>/i.test(content))) {
      return {
        ok: false,
        delay: 0,
      }
    }

    const delayExecArray = /<\|DELAY:(\d+)\|>/i.exec(content)

    const delay = delayExecArray?.[1]
    if (!delay) {
      return {
        ok: false,
        delay: 0,
      }
    }

    const delaySeconds = Number.parseFloat(delay)

    if (delaySeconds <= 0 || Number.isNaN(delaySeconds)) {
      return {
        ok: true,
        delay: 0,
      }
    }

    return {
      ok: true,
      delay: delaySeconds,
    }
  }

  return createQueue<string>({
    handlers: [
      async (ctx) => {
        // iterate through the message to find the emotions
        const { ok, delay } = splitDelays(ctx.data)
        if (ok) {
          ctx.emit('delay', delay)
          await sleep(delay * 1000)
        }
      },
    ],
  })
}

export const usePipelineCharacterSpeechPlaybackQueueStore = defineStore('pipelines:character:speech', () => {
  // Hooks
  const onPlaybackStartedHooks = ref<Array<(payload: { text: string }) => Promise<void> | void>>([])
  const onPlaybackFinishedHooks = ref<Array<(payload: { special: string }) => Promise<void> | void>>([])

  // Hooks registers
  function onPlaybackStarted(hook: (payload: { text: string }) => Promise<void> | void) {
    onPlaybackStartedHooks.value.push(hook)
  }
  function onPlaybackFinished(hook: (payload: { special: string }) => Promise<void> | void) {
    onPlaybackFinishedHooks.value.push(hook)
  }

  const currentAudioSource = shallowRef<AudioBufferSourceNode>()

  const audioContext = shallowRef<AudioContext>()
  const audioAnalyser = shallowRef<AnalyserNode>()

  function connectAudioContext(context: AudioContext) {
    audioContext.value = context
  }

  function connectAudioAnalyser(analyser: AnalyserNode) {
    audioAnalyser.value = analyser
  }

  function clearPlaying() {
    if (currentAudioSource) {
      try {
        currentAudioSource.value?.stop()
        currentAudioSource.value?.disconnect()
      }
      catch {}
      currentAudioSource.value = undefined
    }
  }

  const playbackQueue = ref(invoke(() => {
    return createQueue<{ audioBuffer: AudioBuffer, text: string, special: string | null }>({
      handlers: [
        async (ctx) => {
          return new Promise(async (resolve) => {
            try {
              if (!ctx.data.audioBuffer) {
                console.error('[Playback] ❌ AudioBuffer 不存在')
                resolve()
                return
              }
              
              clearPlaying()

              if (!audioContext.value) {
                console.error('[Playback] ❌ AudioContext 未初始化')
                resolve()
                return
              }

              if (!audioContext.value.destination) {
                console.error('[Playback] ❌ AudioContext.destination 不存在')
                resolve()
                return
              }

              // 确保 AudioContext 处于运行状态
              if (audioContext.value.state === 'suspended') {
                try {
                  await audioContext.value.resume()
                } catch (error) {
                  console.error('[Playback] ❌ 恢复 AudioContext 失败:', error)
                  resolve()
                  return
                }
              }
              
              // 再次检查状态
              if (audioContext.value.state !== 'running') {
                try {
                  await audioContext.value.resume()
                } catch (error) {
                  console.error('[Playback] ❌ 强制恢复 AudioContext 失败:', error)
                  // 即使恢复失败，也继续尝试播放
                }
              }

              // Create an AudioBufferSourceNode
              const source = audioContext.value.createBufferSource()
              source.buffer = ctx.data.audioBuffer

              // Connect the source to the AudioContext's destination (the speakers)
              source.connect(audioContext.value.destination)
              
              // Connect the source to the analyzer (if available)
              if (audioAnalyser.value) {
                source.connect(audioAnalyser.value)
              }

              // Start playing the audio
              for (const hook of onPlaybackStartedHooks.value) hook({ text: ctx.data.text })

              currentAudioSource.value = source
              
              try {
                // 再次确保 AudioContext 处于运行状态
                if (audioContext.value.state !== 'running') {
                  await audioContext.value.resume()
                }
                
                source.start(0)
              } catch (error) {
                console.error('[Playback] ❌ 启动音频播放失败:', error)
                if (error instanceof Error) {
                  console.error('[Playback] 错误详情:', error.message, error.stack)
                }
                resolve()
                return
              }
              
              source.onended = () => {
                // Play special token: delay or emotion
                if (ctx.data.special) {
                  for (const hook of onPlaybackFinishedHooks.value)
                    hook({ special: ctx.data.special })
                }

                if (currentAudioSource.value === source) {
                  currentAudioSource.value = undefined
                }
                resolve()
              }
              
              source.onerror = (error) => {
                console.error('[Playback] ❌ 音频播放错误:', error)
                resolve()
              }
            } catch (error) {
              console.error('[Playback] ❌ 播放过程中发生未捕获的错误:', error)
              if (error instanceof Error) {
                console.error('[Playback] 错误详情:', error.message, error.stack)
              }
              resolve()
            }
          })
        },
      ],
    })
  }))

  function clearQueue() {
    playbackQueue.value.clear()
  }

  function clearAll() {
    clearPlaying()
    clearQueue()
  }

  return {
    onPlaybackStarted,
    onPlaybackFinished,

    connectAudioContext,
    connectAudioAnalyser,
    clearPlaying,
    clearQueue,
    clearAll,

    currentAudioSource,
    playbackQueue,
    audioContext, // 暴露 audioContext 供外部使用
  }
})

export const usePipelineWorkflowTextSegmentationStore = defineStore('pipelines:workflows:text-segmentation', () => {
  // Hooks
  const onTextSegmentedHooks = ref<Array<(segment: TTSChunkItem) => Promise<void> | void>>([])

  // Hooks registers
  function onTextSegmented(hook: (segment: TTSChunkItem) => Promise<void> | void) {
    onTextSegmentedHooks.value.push(hook)
  }

  function clearHooks() {
    onTextSegmentedHooks.value = []
  }

  const textSegmentationQueue = ref(invoke(() => {
    const textSegmentationStream = ref()
    const textSegmentationStreamController = ref<ReadableStreamDefaultController<Uint8Array>>()

    const encoder = new TextEncoder()

    const { stream, controller } = createControllableStream<Uint8Array>()
    textSegmentationStream.value = stream
    textSegmentationStreamController.value = controller
    // This is the queue for pending special tokens
    const pendingSpecials: string[] = []

    chunkEmitter(stream.getReader(), pendingSpecials, async (chunk) => {
      for (const hook of onTextSegmentedHooks.value) {
        await hook(chunk)
      }
    })

    return createQueue<TextSegmentationItem>({
      handlers: [
        async (ctx) => {
          if (ctx.data.type === 'literal') {
            controller.enqueue(encoder.encode(ctx.data.value))
          }
          else {
            // Special literal, need to be flushed in tts rechunking
            // console.debug("TextSegmentationQueue: Special enqueue", encoder.encode(TTS_SPECIAL_TOKEN))
            pendingSpecials.push(ctx.data.value)
            controller.enqueue(encoder.encode(TTS_SPECIAL_TOKEN))
          }
        },
      ],
    })
  }))

  return {
    onTextSegmented,
    clearHooks,

    textSegmentationQueue,
  }
})

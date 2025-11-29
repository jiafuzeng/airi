import type { SpeechProviderWithExtraOptions } from '@xsai-ext/shared-providers'

import type { VoiceInfo } from '../providers'

import { useLocalStorage } from '@vueuse/core'
import { generateSpeech } from '@xsai/generate-speech'
import { defineStore, storeToRefs } from 'pinia'
import { computed, onMounted, ref, watch } from 'vue'
import { toXml } from 'xast-util-to-xml'
import { x } from 'xastscript'

import { useProvidersStore } from '../providers'

export const useSpeechStore = defineStore('speech', () => {
  const providersStore = useProvidersStore()
  const { allAudioSpeechProvidersMetadata } = storeToRefs(providersStore)

  // State
  const activeSpeechProvider = useLocalStorage('settings/speech/active-provider', '')
  const activeSpeechModel = useLocalStorage('settings/speech/active-model', 'eleven_multilingual_v2')
  const activeSpeechVoiceId = useLocalStorage<string>('settings/speech/voice', '')
  const activeSpeechVoice = ref<VoiceInfo>()

  const pitch = useLocalStorage('settings/speech/pitch', 0)
  const rate = useLocalStorage('settings/speech/rate', 1)
  const ssmlEnabled = useLocalStorage('settings/speech/ssml-enabled', false)
  const isLoadingSpeechProviderVoices = ref(false)
  const speechProviderError = ref<string | null>(null)
  const availableVoices = ref<Record<string, VoiceInfo[]>>({})
  const selectedLanguage = useLocalStorage('settings/speech/language', 'en-US')
  const modelSearchQuery = ref('')

  // Computed properties
  const availableSpeechProvidersMetadata = computed(() => allAudioSpeechProvidersMetadata.value)

  // Computed properties
  const supportsModelListing = computed(() => {
    return providersStore.getProviderMetadata(activeSpeechProvider.value)?.capabilities.listModels !== undefined
  })

  const providerModels = computed(() => {
    return providersStore.getModelsForProvider(activeSpeechProvider.value)
  })

  const isLoadingActiveProviderModels = computed(() => {
    return providersStore.isLoadingModels[activeSpeechProvider.value] || false
  })

  const activeProviderModelError = computed(() => {
    return providersStore.modelLoadError[activeSpeechProvider.value] || null
  })

  const filteredModels = computed(() => {
    if (!modelSearchQuery.value.trim()) {
      return providerModels.value
    }

    const query = modelSearchQuery.value.toLowerCase().trim()
    return providerModels.value.filter(model =>
      model.name.toLowerCase().includes(query)
      || model.id.toLowerCase().includes(query)
      || (model.description && model.description.toLowerCase().includes(query)),
    )
  })

  const supportsSSML = computed(() => {
    // Currently only ElevenLabs and some other providers support SSML
    // only part voices are support SSML in cosyvoice-v2 which is provided by alibaba
    if (activeSpeechProvider.value === 'alibaba-cloud-model-studio' && activeSpeechModel.value === 'cosyvoice-v2') {
      return true
    }
    return ['elevenlabs', 'microsoft-speech', 'azure-speech', 'google', 'volcengine'].includes(activeSpeechProvider.value)
  })

  async function loadVoicesForProvider(provider: string) {
    if (!provider) {
      return []
    }

    isLoadingSpeechProviderVoices.value = true
    speechProviderError.value = null

    try {
      let voices = await providersStore.getProviderMetadata(provider).capabilities.listVoices?.(providersStore.getProviderConfig(provider)) || []
      
      // 对于 GPT-SoVITS，从 voicePorts 配置中加载自定义声线
      if (provider === 'gpt-sovits') {
        const providerConfig = providersStore.getProviderConfig(provider)
        const voicePorts = providerConfig.voicePorts as Array<{ name: string, port: string }> | undefined
        if (voicePorts && Array.isArray(voicePorts)) {
          const customVoices = voicePorts.map(voicePort => ({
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
          voices = [...voices, ...customVoices]
        }
      }
      
      availableVoices.value[provider] = voices
      return voices
    }
    catch (error) {
      console.error(`Error fetching voices for ${provider}:`, error)
      speechProviderError.value = error instanceof Error ? error.message : 'Unknown error'
      return []
    }
    finally {
      isLoadingSpeechProviderVoices.value = false
    }
  }

  // Get voices for a specific provider
  function getVoicesForProvider(provider: string) {
    return availableVoices.value[provider] || []
  }

  // Watch for provider changes and load voices
  watch(activeSpeechProvider, async (newProvider) => {
    if (newProvider) {
      await loadVoicesForProvider(newProvider)
      // 加载完成后，尝试设置 activeSpeechVoice
      if (activeSpeechVoiceId.value) {
        const voices = availableVoices.value[newProvider] || []
        activeSpeechVoice.value = voices.find(voice => voice.id === activeSpeechVoiceId.value)
        if (!activeSpeechVoice.value) {
          console.warn('[SpeechStore] 未找到保存的语音 ID:', activeSpeechVoiceId.value)
        }
      }
      // Don't reset voice settings when changing providers to allow for persistence
    }
  })

  onMounted(() => {
    loadVoicesForProvider(activeSpeechProvider.value).then(() => {
      if (activeSpeechVoiceId.value) {
        activeSpeechVoice.value = availableVoices.value[activeSpeechProvider.value]?.find(voice => voice.id === activeSpeechVoiceId.value)
      }
    })
  })

  watch(activeSpeechVoiceId, (voiceId) => {
    if (voiceId && activeSpeechProvider.value) {
      const voices = availableVoices.value[activeSpeechProvider.value] || []
      const voice = voices.find(v => v.id === voiceId)
      if (voice) {
        activeSpeechVoice.value = voice
      } else {
        console.warn('[SpeechStore] 未找到语音 ID:', voiceId)
        activeSpeechVoice.value = undefined
      }
    } else if (!voiceId) {
      activeSpeechVoice.value = undefined
    }
  }, {
    immediate: true,
  })

  watch(availableVoices, (voices) => {
    if (activeSpeechVoiceId.value && activeSpeechProvider.value) {
      const providerVoices = voices[activeSpeechProvider.value] || []
      const voice = providerVoices.find(v => v.id === activeSpeechVoiceId.value)
      if (voice) {
        activeSpeechVoice.value = voice
      } else {
        console.warn('[SpeechStore] availableVoices 更新，但未找到语音 ID:', activeSpeechVoiceId.value)
      }
    }
  }, {
    immediate: true,
    deep: true,
  })
  
  // 监听 GPT-SoVITS 的 voicePorts 配置变化
  watch(() => {
    if (activeSpeechProvider.value === 'gpt-sovits') {
      const config = providersStore.getProviderConfig('gpt-sovits')
      return config.voicePorts
    }
    return null
  }, async (voicePorts) => {
    if (activeSpeechProvider.value === 'gpt-sovits' && voicePorts) {
      await loadVoicesForProvider('gpt-sovits')
    }
  }, {
    deep: true,
  })

  /**
   * Generate speech using the specified provider and settings
   *
   * @param provider The speech provider instance
   * @param model The model to use
   * @param input The text input to convert to speech
   * @param voice The voice ID to use
   * @param providerConfig Additional provider configuration
   * @returns ArrayBuffer containing the audio data
   */
  async function speech(
    provider: SpeechProviderWithExtraOptions<string, any>,
    model: string,
    input: string,
    voice: string,
    providerConfig: Record<string, any> = {},
  ): Promise<ArrayBuffer> {
    // GPT-SoVITS 使用自定义 API 格式，需要特殊处理
    if (activeSpeechProvider.value === 'gpt-sovits') {
      if (!input || !input.trim()) {
        throw new Error('输入文本不能为空')
      }

      // 确保 baseUrl 存在
      if (!providerConfig.baseUrl) {
        throw new Error('请先配置 GPT-SoVITS Base URL（默认: http://127.0.0.1）')
      }

      // 处理 baseUrl，确保格式正确（只包含地址，不包含端口号）
      let apiBaseUrl = String(providerConfig.baseUrl).trim()
      if (!apiBaseUrl) {
        throw new Error('Base URL 不能为空')
      }

      // 移除末尾的斜杠
      if (apiBaseUrl.endsWith('/')) {
        apiBaseUrl = apiBaseUrl.slice(0, -1)
      }

      // 移除端口号（如果存在）
      const urlMatch = apiBaseUrl.match(/^(https?:\/\/[^:]+)(:\d+)?/)
      if (urlMatch) {
        apiBaseUrl = urlMatch[1] // 只保留协议和地址部分
      }
      else {
        // 如果没有协议，添加默认的 http://
        if (!apiBaseUrl.startsWith('http://') && !apiBaseUrl.startsWith('https://')) {
          apiBaseUrl = `http://${apiBaseUrl}`
        }
      }

      // 从 voice 获取端口号（voice ID 就是端口号）
      const port = voice || '9880'
      if (!port || !/^\d+$/.test(port)) {
        throw new Error(`无效的端口号: ${port}`)
      }

      // 从 baseUrl 中提取主机地址（用于代理路径）
      const baseUrlObj = new URL(apiBaseUrl)
      const targetHost = baseUrlObj.hostname // 提取主机名，如 127.0.0.1 或 103.231.86.148

      // 构建完整的 API URL: baseUrl + 端口号 + /tts
      const apiUrl = `${apiBaseUrl}:${port}/tts`

      // 准备请求参数
      const params = {
        text: input.trim(),
        text_lang: providerConfig.textLang || 'zh',
        text_split_method: providerConfig.textSplitMethod || 'cut5',
        batch_size: providerConfig.batchSize || 1,
        media_type: providerConfig.mediaType || 'wav',
        streaming_mode: true,
        top_k: providerConfig.topK || 5,
        top_p: providerConfig.topP || 1.0,
        temperature: providerConfig.temperature || 1.0,
        speed_factor: providerConfig.speedFactor || 1.0,
        parallel_infer: true,
        repetition_penalty: 1.35,
      }

      try {
        // 自动检测并使用代理，避免证书和 CORS 问题（用户无感知）
        const isHttps = typeof window !== 'undefined' && window.location.protocol === 'https:'
        const isHttpsTarget = apiBaseUrl.startsWith('https://')
        const shouldUseProxy = isHttps || isHttpsTarget // HTTPS 页面或 HTTPS 目标都使用代理

        let finalUrl: string
        if (shouldUseProxy) {
          // 使用代理路径：/api/gpt-sovits/目标地址/端口号/tts
          const urlObj = new URL(`/api/gpt-sovits/${targetHost}/${port}/tts`, window.location.origin)
          Object.keys(params).forEach((key) => {
            const value = params[key as keyof typeof params]
            if (value !== undefined && value !== null) {
              urlObj.searchParams.append(key, String(value))
            }
          })
          finalUrl = urlObj.toString()
        }
        else {
          // 直接使用配置的 IP + 端口/tts 进行请求（HTTP 环境）
          const url = new URL(apiUrl)
          Object.keys(params).forEach((key) => {
            const value = params[key as keyof typeof params]
            if (value !== undefined && value !== null) {
              url.searchParams.append(key, String(value))
            }
          })
          finalUrl = url.toString()
        }

        const response = await fetch(finalUrl, {
          method: 'GET',
          headers: {
            Accept: 'audio/*',
          },
          // 增加超时时间，因为 GPT-SoVITS 可能需要较长时间生成音频
          signal: AbortSignal.timeout(60000), // 60 秒超时
          mode: 'cors', // 明确指定 CORS 模式
        })

        if (!response.ok) {
          let errorText = 'Unknown error'
          try {
            errorText = await response.text()
          }
          catch {
            // 忽略文本解析错误
          }
          throw new Error(`GPT-SoVITS API 请求失败: ${response.status} ${response.statusText}. ${errorText}`)
        }

        // 读取流式响应
        const arrayBuffer = await response.arrayBuffer()

        if (arrayBuffer.byteLength === 0) {
          throw new Error('GPT-SoVITS API 返回了空的音频数据')
        }

        return arrayBuffer
      }
      catch (error) {
        if (error instanceof Error) {
          // 如果是超时错误
          if (error.name === 'TimeoutError' || error.message.includes('timeout')) {
            throw new Error('GPT-SoVITS API 请求超时，请检查服务是否正常运行')
          }
          // 如果是网络错误
          if (error.message.includes('Failed to fetch') || error.message.includes('NetworkError')) {
            throw new Error(`无法连接到 GPT-SoVITS 服务 (${apiBaseUrl})，请确保服务正在运行`)
          }
          throw error
        }
        throw new Error(`未知错误: ${String(error)}`)
      }
    }

    // 其他 provider 使用标准的 generateSpeech 函数
    const response = await generateSpeech({
      ...provider.speech(model, {
        ...providerConfig,
      }),
      input,
      voice,
    })

    return response
  }

  function generateSSML(
    text: string,
    voice: VoiceInfo,
    providerConfig?: Record<string, any>,
  ): string {
    const pitch = providerConfig?.pitch
    const speed = providerConfig?.speed
    const volume = providerConfig?.volume

    const prosody = {
      pitch: pitch != null
        ? pitch > 0
          ? `+${pitch}%`
          : `-${pitch}%`
        : undefined,
      rate: speed != null
        ? speed !== 1.0
          ? `${speed}`
          : '1'
        : undefined,
      volume: volume != null
        ? volume > 0
          ? `+${volume}%`
          : `${volume}%`
        : undefined,
    }

    const ssmlXast = x('speak', { 'version': '1.0', 'xmlns': 'http://www.w3.org/2001/10/synthesis', 'xml:lang': voice.languages[0]?.code || 'en-US' }, [
      x('voice', { name: voice.id, gender: voice.gender || 'neutral' }, [
        Object.entries(prosody).filter(([_, value]) => value != null).length > 0
          ? x('prosody', {
              pitch: pitch != null ? pitch > 0 ? `+${pitch}%` : `-${pitch}%` : undefined,
              rate: speed != null ? speed !== 1.0 ? `${speed}` : '1' : undefined,
              volume: volume != null ? volume > 0 ? `+${volume}%` : `${volume}%` : undefined,
            }, [
              text,
            ])
          : text,
      ]),
    ])

    return toXml(ssmlXast)
  }

  const configured = computed(() => {
    return !!activeSpeechProvider.value && !!activeSpeechModel.value && !!activeSpeechVoiceId.value
  })

  return {
    // State
    configured,
    activeSpeechProvider,
    activeSpeechModel,
    activeSpeechVoice,
    activeSpeechVoiceId,
    pitch,
    rate,
    ssmlEnabled,
    selectedLanguage,
    isLoadingSpeechProviderVoices,
    speechProviderError,
    availableVoices,
    modelSearchQuery,

    // Computed
    availableSpeechProvidersMetadata,
    supportsSSML,
    supportsModelListing,
    providerModels,
    isLoadingActiveProviderModels,
    activeProviderModelError,
    filteredModels,

    // Actions
    speech,
    loadVoicesForProvider,
    getVoicesForProvider,
    generateSSML,
  }
})

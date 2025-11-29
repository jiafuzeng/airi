<script setup lang="ts">
import {
  SpeechPlayground,
  SpeechProviderSettings,
} from '@proj-airi/stage-ui/components'
import { useProvidersStore } from '@proj-airi/stage-ui/stores/providers'
import { FieldInput, FieldRange, FieldSelect } from '@proj-airi/ui'
import { storeToRefs } from 'pinia'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'

// 保存状态
const isSaving = ref(false)
const saveSuccess = ref(false)

const providersStore = useProvidersStore()
const { providers } = storeToRefs(providersStore)
const { t } = useI18n()

const providerId = 'gpt-sovits'
const defaultModel = 'gpt-sovits'

// 配置项
const textLang = computed({
  get: () => (providers.value[providerId]?.textLang as string) || 'zh',
  set: (value: string) => {
    if (!providers.value[providerId])
      providers.value[providerId] = {}
    providers.value[providerId].textLang = value
  },
})

const textSplitMethod = computed({
  get: () => (providers.value[providerId]?.textSplitMethod as string) || 'cut5',
  set: (value: string) => {
    if (!providers.value[providerId])
      providers.value[providerId] = {}
    providers.value[providerId].textSplitMethod = value
  },
})

const speedFactor = ref<number>(1.0)
const topK = ref<number>(5)
const topP = ref<number>(1.0)
const temperature = ref<number>(1.0)

// 检查配置
const apiKeyConfigured = computed(() => true) // GPT-SoVITS 不需要 API Key

// 声线配置（端口号列表）
const voicePorts = computed({
  get: () => {
    const ports = providers.value[providerId]?.voicePorts as Array<{ name: string, port: string }> | undefined
    return ports || [
      { name: '声线 1', port: '9880' },
    ]
  },
  set: (value: Array<{ name: string, port: string }>) => {
    if (!providers.value[providerId])
      providers.value[providerId] = {}
    providers.value[providerId].voicePorts = value
  },
})

// 可用的语音（基于端口号）
const availableVoices = computed(() => {
  return voicePorts.value.map(voicePort => ({
    id: voicePort.port, // 使用端口号作为 ID
    name: `${voicePort.name} (端口: ${voicePort.port})`, // 显示名字和端口号
    provider: 'gpt-sovits',
    languages: [
      { code: 'zh', title: 'Chinese' },
      { code: 'ja', title: 'Japanese' },
      { code: 'en', title: 'English' },
    ],
  }))
})

// 从配置加载参数
watch(() => providers.value[providerId], (config) => {
  if (config) {
    speedFactor.value = (config.speedFactor as number) || 1.0
    topK.value = (config.topK as number) || 5
    topP.value = (config.topP as number) || 1.0
    temperature.value = (config.temperature as number) || 1.0

    // 加载声线配置
    if (config.voicePorts && Array.isArray(config.voicePorts)) {
      voicePorts.value = config.voicePorts as Array<{ name: string, port: string }>
    }
  }
}, { immediate: true })

// 保存参数到配置
watch([speedFactor, topK, topP, temperature], () => {
  if (!providers.value[providerId])
    providers.value[providerId] = {}
  providers.value[providerId].speedFactor = speedFactor.value
  providers.value[providerId].topK = topK.value
  providers.value[providerId].topP = topP.value
  providers.value[providerId].temperature = temperature.value
})

// 保存声线配置到配置
watch(voicePorts, () => {
  if (!providers.value[providerId])
    providers.value[providerId] = {}
  providers.value[providerId].voicePorts = voicePorts.value
}, { deep: true })

// 手动保存所有设置
async function handleSaveSettings() {
  isSaving.value = true
  saveSuccess.value = false

  try {
    // 确保配置对象存在
    if (!providers.value[providerId])
      providers.value[providerId] = {}

    // 保存所有配置
    providers.value[providerId] = {
      ...providers.value[providerId],
      textLang: textLang.value,
      textSplitMethod: textSplitMethod.value,
      speedFactor: speedFactor.value,
      topK: topK.value,
      topP: topP.value,
      temperature: temperature.value,
      voicePorts: voicePorts.value,
    }

    // 模拟保存延迟，提供视觉反馈
    await new Promise(resolve => setTimeout(resolve, 300))

    saveSuccess.value = true
    // 3秒后隐藏成功提示
    setTimeout(() => {
      saveSuccess.value = false
    }, 3000)
  }
  catch (error) {
    console.error('保存设置失败:', error)
  }
  finally {
    isSaving.value = false
  }
}

// 生成语音的函数（自定义实现，因为 GPT-SoVITS API 格式不兼容 OpenAI）
async function handleGenerateSpeech(input: string, voiceId: string, _useSSML: boolean) {
  if (!input || !input.trim()) {
    throw new Error('输入文本不能为空')
  }

  const config = providersStore.getProviderConfig(providerId)

  // 确保 baseUrl 存在
  if (!config.baseUrl) {
    throw new Error('请先配置 Base URL（默认: http://127.0.0.1）')
  }

  // 处理 baseUrl，确保格式正确（只包含地址，不包含端口号）
  let apiBaseUrl = String(config.baseUrl).trim()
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

  // 从 voiceId 获取端口号（voiceId 就是端口号）
  const port = voiceId || '9880'
  if (!port || !/^\d+$/.test(port)) {
    throw new Error(`无效的端口号: ${port}`)
  }

  // 从 baseUrl 中提取主机地址（用于代理路径）
  const baseUrlObj = new URL(apiBaseUrl)
  const targetHost = baseUrlObj.hostname // 提取主机名，如 127.0.0.1 或 103.231.86.148

  // 构建完整的 API URL: baseUrl + 端口号 + /tts
  const apiUrl = `${apiBaseUrl}:${port}/tts`
  console.info('[GPT-SoVITS] 请求 URL:', apiUrl)

  // 检测输入文本的语言（简单的启发式检测）
  function detectLanguage(text: string): string {
    // 检测中文字符（包括中文标点）
    const chineseRegex = /[\u4E00-\u9FFF\u3000-\u303F\uFF00-\uFFEF]/
    // 检测日文字符（平假名、片假名、汉字）
    const japaneseRegex = /[\u3040-\u309F\u30A0-\u30FF\u4E00-\u9FFF]/
    // 检测英文字符
    const englishRegex = /[a-z]/i

    if (chineseRegex.test(text)) {
      return 'zh'
    }
    if (japaneseRegex.test(text)) {
      return 'ja'
    }
    if (englishRegex.test(text)) {
      return 'en'
    }
    // 默认返回配置的语言
    return (textLang.value || config.textLang || 'zh') as string
  }

  // 自动检测语言，但优先使用用户配置的语言
  const detectedLang = detectLanguage(input.trim())
  const finalLang = textLang.value || config.textLang || detectedLang

  // 准备请求参数（使用当前配置的值）
  const params = {
    text: input.trim(),
    text_lang: finalLang,
    text_split_method: textSplitMethod.value || config.textSplitMethod || 'cut5',
    batch_size: config.batchSize || 1,
    media_type: config.mediaType || 'wav',
    streaming_mode: true,
    top_k: topK.value || config.topK || 5,
    top_p: topP.value || config.topP || 1.0,
    temperature: temperature.value || config.temperature || 1.0,
    speed_factor: speedFactor.value || config.speedFactor || 1.0,
    parallel_infer: true,
    repetition_penalty: 1.35,
  }

  try {
    // 自动检测并使用代理，避免证书和 CORS 问题（用户无感知）
    // 如果当前页面是 HTTPS，或者目标服务器是 HTTPS，则使用代理
    const isHttps = window.location.protocol === 'https:'
    const isHttpsTarget = apiBaseUrl.startsWith('https://')
    const shouldUseProxy = isHttps || isHttpsTarget // HTTPS 页面或 HTTPS 目标都使用代理

    let finalUrl: string
    if (shouldUseProxy) {
      // 使用代理路径：/api/gpt-sovits/目标地址/端口号/tts
      // 代理会自动处理证书验证和 CORS，用户完全无感知
      const urlObj = new URL(`/api/gpt-sovits/${targetHost}/${port}/tts`, window.location.origin)
      Object.keys(params).forEach((key) => {
        const value = params[key as keyof typeof params]
        if (value !== undefined && value !== null) {
          urlObj.searchParams.append(key, String(value))
        }
      })
      finalUrl = urlObj.toString()
      console.info('[GPT-SoVITS] ✅ 使用代理路径（自动处理证书和 CORS，用户无感知）')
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
      console.info('[GPT-SoVITS] ⚠️ 直接请求目标地址（HTTP 环境）')
    }

    console.info('[GPT-SoVITS] 输入文本:', input.trim())
    console.info('[GPT-SoVITS] 检测到的语言:', detectedLang)
    console.info('[GPT-SoVITS] 配置的语言 (textLang.value):', textLang.value)
    console.info('[GPT-SoVITS] 配置的语言 (config.textLang):', config.textLang)
    console.info('[GPT-SoVITS] 最终使用的语言 (text_lang):', finalLang)
    console.info('[GPT-SoVITS] Base URL:', apiBaseUrl)
    console.info('[GPT-SoVITS] 端口号:', port)
    console.info('[GPT-SoVITS] 原始 API URL:', apiUrl)
    console.info('[GPT-SoVITS] 最终请求 URL:', finalUrl)
    console.info('[GPT-SoVITS] 请求参数:', params)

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

      // 如果是 404 错误，提示可能的原因
      if (response.status === 404) {
        throw new Error(`GPT-SoVITS API 请求失败: 404 Not Found\n\n可能的原因:\n1. 目标服务器未运行在端口 ${port}\n2. API 路径不正确\n3. 服务器地址配置错误\n\n请求的目标地址: ${finalUrl}\n请确认服务器是否在 ${apiBaseUrl}:${port} 上运行`)
      }

      throw new Error(`GPT-SoVITS API 请求失败: ${response.status} ${response.statusText}. ${errorText}`)
    }

    // 检查响应类型
    const contentType = response.headers.get('content-type')
    console.info('[GPT-SoVITS] 响应 Content-Type:', contentType)
    console.info('[GPT-SoVITS] 响应状态:', response.status, response.statusText)

    if (!contentType || !contentType.includes('audio')) {
      console.warn('[GPT-SoVITS] 响应类型不是音频:', contentType)
    }

    // 读取流式响应
    const arrayBuffer = await response.arrayBuffer()

    if (arrayBuffer.byteLength === 0) {
      throw new Error('GPT-SoVITS API 返回了空的音频数据')
    }

    console.info('[GPT-SoVITS] 音频数据大小:', `${arrayBuffer.byteLength} bytes`)

    // 验证数据是否是有效的 WAV 文件
    const header = new Uint8Array(arrayBuffer.slice(0, 4))
    const headerStr = String.fromCharCode(...header)
    console.info('[GPT-SoVITS] 数据文件头:', headerStr)

    if (headerStr !== 'RIFF' && headerStr !== 'riff') {
      console.warn('[GPT-SoVITS] 警告: 数据文件头不是 RIFF，可能不是有效的 WAV 文件')
      // 尝试读取为文本，看看是否是错误信息
      try {
        const textDecoder = new TextDecoder()
        const text = textDecoder.decode(arrayBuffer.slice(0, 500))
        if (text.includes('error') || text.includes('Error') || text.startsWith('{') || text.startsWith('[')) {
          console.error('[GPT-SoVITS] 响应可能是错误信息:', text)
          throw new Error(`GPT-SoVITS API 返回了错误信息: ${text.substring(0, 200)}`)
        }
      }
      catch {
        // 忽略解码错误
      }
    }

    return arrayBuffer
  }
  catch (error) {
    if (error instanceof Error) {
      // 检测 CORS 错误（包括 net::ERR_FAILED 200 这种情况）
      const isCorsError = error.message.includes('CORS')
        || error.message.includes('Access-Control-Allow-Origin')
        || error.message.includes('ERR_FAILED')
        || error.name === 'TypeError' // fetch 被 CORS 阻止时通常抛出 TypeError

      if (isCorsError) {
        console.error('[GPT-SoVITS] CORS 错误:', error.message)
        const isLocalhost = apiBaseUrl.includes('localhost') || apiBaseUrl.includes('127.0.0.1') || apiBaseUrl.includes('0.0.0.0')
        const solution = isLocalhost
          ? `CORS 错误: GPT-SoVITS 服务器 (${apiBaseUrl}:${port}) 未设置 CORS 头。\n\n解决方案（选择其一）:\n\n方案 1 - 在服务器端添加 CORS 头（推荐）:\n   在 GPT-SoVITS 服务器启动时添加以下响应头:\n   Access-Control-Allow-Origin: *\n   Access-Control-Allow-Methods: GET, POST, OPTIONS\n   Access-Control-Allow-Headers: Content-Type\n\n方案 2 - 使用 Vite 代理（仅开发环境）:\n   在 vite.config.ts 的 server.proxy 中添加代理配置\n   然后修改 Base URL 为 /api/gpt-sovits`
          : `CORS 错误: GPT-SoVITS 服务器 (${apiBaseUrl}:${port}) 未设置 CORS 头。\n\n解决方案:\n在 GPT-SoVITS 服务器端添加 CORS 头:\n   Access-Control-Allow-Origin: *\n   Access-Control-Allow-Methods: GET, POST, OPTIONS\n   Access-Control-Allow-Headers: Content-Type\n\n注意: 如果服务器不在你的控制范围内，请联系服务器管理员。`
        throw new Error(solution)
      }
      // 如果是超时错误
      if (error.name === 'TimeoutError' || error.message.includes('timeout')) {
        throw new Error('GPT-SoVITS API 请求超时，请检查服务是否正常运行')
      }
      // 如果是网络错误
      if (error.message.includes('Failed to fetch') || error.message.includes('NetworkError')) {
        throw new Error(`无法连接到 GPT-SoVITS 服务 (${apiBaseUrl}:${port})，请确保服务正在运行`)
      }
      throw error
    }
    throw new Error(`未知错误: ${String(error)}`)
  }
}
</script>

<template>
  <SpeechProviderSettings
    :provider-id="providerId"
    :default-model="defaultModel"
    :hide-api-key="true"
  >
    <template #voice-settings>
      <!-- 声线配置 -->
      <div flex="~ col gap-2">
        <div class="text-sm font-medium">
          声线配置（端口号）
        </div>
        <div v-for="(voicePort, index) in voicePorts" :key="index" flex="~ row gap-2 items-end">
          <FieldInput
            v-model="voicePort.name"
            :label="`声线 ${index + 1} 名称`"
            placeholder="声线名称"
            class="flex-1"
            @update:model-value="voicePorts = [...voicePorts]"
          />
          <FieldInput
            v-model="voicePort.port"
            label="端口号"
            placeholder="9880"
            type="number"
            class="w-32"
            @update:model-value="voicePorts = [...voicePorts]"
          />
          <button
            v-if="voicePorts.length > 1"
            border="red-300 dark:red-800 solid 1"
            rounded px-2 py-1 text-xs
            bg="red-100 dark:red-900/30"
            @click="voicePorts = voicePorts.filter((_, i) => i !== index)"
          >
            删除
          </button>
        </div>
        <button
          border="primary-300 dark:primary-800 solid 1"
          rounded px-3 py-1 text-sm
          bg="primary-100 dark:primary-900/30"
          @click="voicePorts = [...voicePorts, { name: `声线 ${voicePorts.length + 1}`, port: String(9880 + voicePorts.length) }]"
        >
          + 添加声线
        </button>
      </div>

      <!-- 文本语言选择 -->
      <FieldSelect
        v-model="textLang"
        :label="t('settings.pages.providers.provider.gpt-sovits.fields.textLang.label')"
        :description="t('settings.pages.providers.provider.gpt-sovits.fields.textLang.description')"
        :options="[
          { value: 'zh', label: '中文 (Chinese)' },
          { value: 'ja', label: '日文 (Japanese)' },
          { value: 'en', label: '英文 (English)' },
        ]"
      />

      <!-- 文本切分方法 -->
      <FieldSelect
        v-model="textSplitMethod"
        :label="t('settings.pages.providers.provider.gpt-sovits.fields.textSplitMethod.label')"
        :description="t('settings.pages.providers.provider.gpt-sovits.fields.textSplitMethod.description')"
        :options="[
          { value: 'cut0', label: 'cut0' },
          { value: 'cut1', label: 'cut1' },
          { value: 'cut2', label: 'cut2' },
          { value: 'cut3', label: 'cut3' },
          { value: 'cut4', label: 'cut4' },
          { value: 'cut5', label: 'cut5 (推荐)' },
        ]"
      />

      <!-- 语速 -->
      <FieldRange
        v-model="speedFactor"
        :label="t('settings.pages.providers.provider.gpt-sovits.fields.speedFactor.label')"
        :description="t('settings.pages.providers.provider.gpt-sovits.fields.speedFactor.description')"
        :min="0.5"
        :max="2.0"
        :step="0.1"
      />

      <!-- Top K -->
      <FieldRange
        v-model="topK"
        :label="t('settings.pages.providers.provider.gpt-sovits.fields.topK.label')"
        :description="t('settings.pages.providers.provider.gpt-sovits.fields.topK.description')"
        :min="1"
        :max="20"
        :step="1"
      />

      <!-- Top P -->
      <FieldRange
        v-model="topP"
        :label="t('settings.pages.providers.provider.gpt-sovits.fields.topP.label')"
        :description="t('settings.pages.providers.provider.gpt-sovits.fields.topP.description')"
        :min="0.1"
        :max="1.0"
        :step="0.05"
      />

      <!-- Temperature -->
      <FieldRange
        v-model="temperature"
        :label="t('settings.pages.providers.provider.gpt-sovits.fields.temperature.label')"
        :description="t('settings.pages.providers.provider.gpt-sovits.fields.temperature.description')"
        :min="0.1"
        :max="2.0"
        :step="0.1"
      />

      <!-- 保存按钮 -->
      <div flex="~ col gap-2" mt-4>
        <button
          border="primary-300 dark:primary-800 solid 2"
          transition="all duration-250 ease-in-out"
          rounded-lg px-6 py-3 text-sm font-medium
          bg="primary-500 dark:primary-600"
          text="white"
          hover:bg="primary-600 dark:primary-700"
          :disabled="isSaving"
          :class="{ 'opacity-50 cursor-not-allowed': isSaving }"
          @click="handleSaveSettings"
        >
          <div flex="~ row" items-center gap-2 justify-center>
            <div v-if="isSaving" i-solar:loading-circle-bold-duotone animate-spin />
            <div v-else-if="saveSuccess" i-solar:check-circle-bold-duotone />
            <div v-else i-solar:diskette-bold-duotone />
            <span>{{ isSaving ? '保存中...' : saveSuccess ? '保存成功' : '保存设置' }}</span>
          </div>
        </button>
        <div v-if="saveSuccess" class="text-xs text-green-600 dark:text-green-400" flex="~ row" items-center gap-1>
          <div i-solar:check-circle-bold-duotone />
          <span>设置已保存</span>
        </div>
      </div>
    </template>

    <template #playground>
      <SpeechPlayground
        :available-voices="availableVoices"
        :generate-speech="handleGenerateSpeech"
        :api-key-configured="apiKeyConfigured"
        :hide-ssml="true"
        default-text="你好，这是一个 GPT-SoVITS 语音合成测试。"
      />
    </template>
  </SpeechProviderSettings>
</template>

<route lang="yaml">
meta:
  layout: settings
  stageTransition:
    name: slide
</route>

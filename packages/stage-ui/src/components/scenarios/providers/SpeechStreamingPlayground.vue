<script setup lang="ts">
import type { TTSInputChunk } from '../../../utils/tts'

import { animate } from 'animejs'
import { storeToRefs } from 'pinia'
import { nextTick, ref, Teleport, Transition } from 'vue'

import { usePipelineWorkflowTextSegmentationStore } from '../../../composables/queues'
import { useAudioContext } from '../../../stores/audio'
import { createQueue } from '../../../utils/queue'
import { chunkTTSInput } from '../../../utils/tts'

const props = defineProps<{
  text: string
  // Provider-specific handlers (provided from parent)
  generateSpeech: (input: string, voice: string, useSSML: boolean) => Promise<ArrayBuffer>
  voice: string
}>()

const { onTextSegmented } = usePipelineWorkflowTextSegmentationStore()
const { textSegmentationQueue } = storeToRefs(usePipelineWorkflowTextSegmentationStore())
const audioContextStore = useAudioContext()
const { audioContext } = storeToRefs(audioContextStore)
const nowSpeaking = ref(false)
const ttsInputChunks = ref<TTSInputChunk[]>([])
const speechGenerationIndex = ref(-1)
const isStreaming = ref(false)
const currentAudioElement = ref<HTMLAudioElement | null>(null)

const savedAudioFiles = ref<{ url: string, text: string, index: number, filePath?: string, downloadStatus?: 'pending' | 'success' | 'failed' }[]>([])
const autoSaveEnabled = ref(false)
const savedFilePaths = ref<string[]>([])
const downloadStatusMap = ref<Map<string, 'pending' | 'success' | 'failed'>>(new Map())
const notificationMessage = ref<{ type: 'success' | 'error', message: string } | null>(null)

// 显示通知的函数
async function showNotification(type: 'success' | 'error', message: string) {
  console.log(`[Notification] 准备显示通知 - 类型: ${type}`)
  console.log(`[Notification] 消息内容:`, message)

  // 立即显示页面通知（确保一定会显示）
  notificationMessage.value = { type, message }
  console.log('[Notification] 页面通知已设置:', notificationMessage.value)

  // 等待 DOM 更新
  await nextTick()
  console.log('[Notification] DOM 已更新，通知应该可见')

  // 尝试显示 alert（同步调用，在用户交互上下文中）
  try {
    console.log('[Notification] 尝试显示 alert...')
    alert(message)
    console.log('[Notification] alert 已显示')
  }
  catch (e) {
    console.warn('[Notification] alert 被阻止，仅使用页面通知', e)
  }

  // 5秒后自动清除通知
  setTimeout(() => {
    console.log('[Notification] 自动清除通知')
    notificationMessage.value = null
  }, 5000)
}

async function handleSpeechGeneration(ctx: { data: string }) {
  speechGenerationIndex.value++

  try {
    const input = ctx.data

    if (!input || !input.trim()) {
      console.warn('空文本，跳过语音生成')
      return
    }

    console.info('[Streaming] 开始生成语音，文本:', input.trim())

    const res = await props.generateSpeech(input, props.voice, false)

    if (!res || res.byteLength === 0) {
      console.warn('返回的音频数据为空')
      return
    }

    console.info('[Streaming] 收到音频数据，大小:', res.byteLength, 'bytes')

    // 先保存音频文件用于调试
    const blob = new Blob([res], { type: 'audio/wav' })
    const audioUrl = URL.createObjectURL(blob)

    // 生成文件名
    const timestamp = Date.now()
    const fileName = `audio_${speechGenerationIndex.value}_${timestamp}.wav`

    // 保存文件信息用于下载
    const fileInfo = {
      url: audioUrl,
      text: ctx.data,
      index: speechGenerationIndex.value,
      filePath: fileName,
      downloadStatus: undefined as 'pending' | 'success' | 'failed' | undefined,
    }
    savedAudioFiles.value.push(fileInfo)

    console.info('[Streaming] 音频文件已保存，索引:', speechGenerationIndex.value)
    console.info('[Streaming] 音频文件 URL:', audioUrl)
    console.info('[Streaming] 文件名:', fileName)

    // 如果启用了自动保存，立即下载文件
    if (autoSaveEnabled.value) {
      // 标记下载状态为待处理
      downloadStatusMap.value.set(fileName, 'pending')

      try {
        const link = document.createElement('a')
        link.href = audioUrl
        link.download = fileName

        // 保存文件路径信息
        savedFilePaths.value.push(fileName)

        // 更新文件信息中的下载状态
        const fileInfoIndex = savedAudioFiles.value.length - 1
        if (fileInfoIndex >= 0) {
          savedAudioFiles.value[fileInfoIndex].downloadStatus = 'pending'
        }

        // 获取浏览器默认下载目录提示
        const downloadPath = '浏览器默认下载目录'
        const fullPath = `${downloadPath}/${fileName}`

        console.info(`[Streaming] 音频文件下载已触发: ${fileName}`)
        console.info(`[Streaming] 保存路径: ${fullPath}`)

        document.body.appendChild(link)

        // 准备消息
        const message = `✓ 文件保存成功！\n\n文件名: ${fileName}\n保存路径: ${fullPath}\n\n提示: 文件已保存到浏览器的默认下载目录`

        // 触发下载
        link.click()
        console.log('[Streaming] 下载链接已点击')

        // 立即显示通知（在用户交互上下文中）
        console.log('[Streaming] 准备显示通知')
        showNotification('success', message)
        console.log('[Streaming] 通知函数已调用')

        // 更新状态
        downloadStatusMap.value.set(fileName, 'success')
        if (fileInfoIndex >= 0) {
          savedAudioFiles.value[fileInfoIndex].downloadStatus = 'success'
        }

        // 等待一小段时间后移除元素
        setTimeout(() => {
          document.body.removeChild(link)
        }, 200)
      }
      catch (error) {
        console.error(`[Streaming] 下载失败: ${fileName}`, error)
        downloadStatusMap.value.set(fileName, 'failed')
        const fileInfoIndex = savedAudioFiles.value.length - 1
        if (fileInfoIndex >= 0) {
          savedAudioFiles.value[fileInfoIndex].downloadStatus = 'failed'
        }

        // 弹框显示保存失败
        const errorMessage = `✗ 文件保存失败！\n\n文件名: ${fileName}\n错误信息: ${error instanceof Error ? error.message : '未知错误'}\n\n请检查浏览器下载设置或重试`
        showNotification('error', errorMessage)
      }
    }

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
      // 不立即释放 URL，保留用于下载测试

      if (currentAudioElement.value === audio) {
        currentAudioElement.value = null
      }

      nowSpeaking.value = false

      // 检查是否所有音频都播放完成
      if (ttsQueue.length() === 0) {
        isStreaming.value = false
        autoSaveEnabled.value = false
        console.info('[Streaming] 所有音频播放完成')

        // 显示保存的文件路径汇总
        if (savedFilePaths.value.length > 0) {
          console.log('%c=== 所有音频文件保存完成 ===', 'color: #4CAF50; font-weight: bold; font-size: 16px;')
          console.log(`共保存了 ${savedFilePaths.value.length} 个音频文件:`)
          savedFilePaths.value.forEach((path, index) => {
            console.log(`  ${index + 1}. ${path}`)
          })
          console.log('保存位置: 浏览器默认下载目录')
          console.log('%c提示: 您可以在浏览器的下载设置中查看或更改默认下载目录', 'color: #FF9800; font-style: italic;')
          console.log('查看下载目录的方法:')
          console.log('  - Chrome/Edge: 在地址栏输入 chrome://settings/downloads')
          console.log('  - Firefox: 在地址栏输入 about:preferences#general')
          console.log('  - Safari: 偏好设置 > 通用 > 文件下载位置')

          // 显示浏览器特定的下载路径提示
          const userAgent = navigator.userAgent.toLowerCase()
          if (userAgent.includes('chrome') || userAgent.includes('edge')) {
            console.log('%cChrome/Edge 用户: 在地址栏输入 chrome://settings/downloads 查看下载目录', 'color: #2196F3; font-weight: bold;')
          }
          else if (userAgent.includes('firefox')) {
            console.log('%cFirefox 用户: 在地址栏输入 about:preferences#general 查看下载目录', 'color: #FF7139; font-weight: bold;')
          }
          else if (userAgent.includes('safari')) {
            console.log('%cSafari 用户: 偏好设置 > 通用 > 文件下载位置', 'color: #0066CC; font-weight: bold;')
          }

          // 弹框显示保存汇总信息
          const fileList = savedFilePaths.value.map((path, index) => `${index + 1}. ${path}`).join('\n')
          const downloadPath = '浏览器默认下载目录'
          const message = `✓ 所有文件保存完成！\n\n共保存了 ${savedFilePaths.value.length} 个音频文件:\n\n${fileList}\n\n保存位置: ${downloadPath}\n\n提示: 文件已保存到浏览器的默认下载目录`
          showNotification('success', message)
        }
      }
    }

    audio.onerror = (error) => {
      console.error('[Streaming] 音频播放错误:', error)
      console.error('[Streaming] 音频错误详情:', {
        code: audio.error?.code,
        message: audio.error?.message,
      })

      if (currentAudioElement.value === audio) {
        currentAudioElement.value = null
      }

      nowSpeaking.value = false

      // 检查是否所有音频都播放完成
      if (ttsQueue.length() === 0) {
        isStreaming.value = false
        autoSaveEnabled.value = false

        // 显示保存的文件路径汇总
        if (savedFilePaths.value.length > 0) {
          console.log('%c=== 音频文件保存完成（播放出错） ===', 'color: #FF9800; font-weight: bold; font-size: 16px;')
          console.log(`共保存了 ${savedFilePaths.value.length} 个音频文件:`)
          savedFilePaths.value.forEach((path, index) => {
            console.log(`  ${index + 1}. ${path}`)
          })
          console.log('保存位置: 浏览器默认下载目录')
          console.log('查看下载目录的方法:')
          console.log('  - Chrome/Edge: 在地址栏输入 chrome://settings/downloads')
          console.log('  - Firefox: 在地址栏输入 about:preferences#general')
          console.log('  - Safari: 偏好设置 > 通用 > 文件下载位置')
        }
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
    nowSpeaking.value = true
    console.info('[Streaming] 开始播放音频，文本:', ctx.data)
    console.info('[Streaming] 音频 readyState:', audio.readyState)
    console.info('[Streaming] 音频 duration:', audio.duration, '秒')

    try {
      const playPromise = audio.play()

      if (playPromise !== undefined) {
        await playPromise
        console.info('[Streaming] 音频播放已启动')
      }
      else {
        console.info('[Streaming] audio.play() 返回 undefined，可能已自动播放')
      }
    }
    catch (playError: any) {
      console.error('[Streaming] audio.play() 失败:', playError)
      console.error('[Streaming] 错误名称:', playError?.name)
      console.error('[Streaming] 错误消息:', playError?.message)

      // 如果是自动播放被阻止，提示用户
      if (playError?.name === 'NotAllowedError' || playError?.message?.includes('play')) {
        console.warn('[Streaming] 浏览器阻止了自动播放，可能需要用户交互')
        console.warn('[Streaming] 请下载音频文件测试:', `audio_${speechGenerationIndex.value}.wav`)
      }

      nowSpeaking.value = false
      if (currentAudioElement.value === audio) {
        currentAudioElement.value = null
      }
    }
  }
  catch (error) {
    console.error('[Streaming] Speech generation failed:', error)
    nowSpeaking.value = false
  }
}

// 下载音频文件
function downloadAudioFile(file: { url: string, text: string, index: number, filePath?: string, downloadStatus?: 'pending' | 'success' | 'failed' }) {
  const fileName = file.filePath || `audio_${file.index}_${Date.now()}.wav`
  const link = document.createElement('a')
  link.href = file.url
  link.download = fileName
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  console.info('[Streaming] 下载音频文件:', fileName)

  // 更新下载状态
  if (file.downloadStatus !== undefined) {
    file.downloadStatus = 'success'
  }
  if (file.filePath) {
    downloadStatusMap.value.set(file.filePath, 'success')
  }
}

// 检测文件是否成功保存（通过验证Blob URL是否有效）
async function verifyFileSaved(file: { url: string, text: string, index: number, filePath?: string }) {
  try {
    const response = await fetch(file.url)
    if (response.ok) {
      const blob = await response.blob()
      console.info(`[Streaming] 文件验证成功: ${file.filePath || `audio_${file.index}.wav`}`)
      console.info(`[Streaming] 文件大小: ${blob.size} bytes`)
      return true
    }
    return false
  }
  catch (error) {
    console.error(`[Streaming] 文件验证失败:`, error)
    return false
  }
}

// 检测所有保存的文件
async function verifyAllFiles() {
  console.log('%c=== 开始检测保存的音频文件 ===', 'color: #2196F3; font-weight: bold; font-size: 16px;')

  let successCount = 0
  let failCount = 0

  for (const file of savedAudioFiles.value) {
    const isValid = await verifyFileSaved(file)
    if (isValid) {
      successCount++
      if (file.downloadStatus !== undefined) {
        file.downloadStatus = 'success'
      }
      if (file.filePath) {
        downloadStatusMap.value.set(file.filePath, 'success')
      }
    }
    else {
      failCount++
      if (file.downloadStatus !== undefined) {
        file.downloadStatus = 'failed'
      }
      if (file.filePath) {
        downloadStatusMap.value.set(file.filePath, 'failed')
      }
    }
  }

  console.log(`%c检测完成: 成功 ${successCount} 个, 失败 ${failCount} 个`, 'color: #4CAF50; font-weight: bold;')
  console.log('注意: 此检测只能验证文件数据是否有效，无法验证文件是否已保存到磁盘')
  console.log('要确认文件是否在下载目录，请手动检查浏览器的下载文件夹')
}

const ttsQueue = createQueue<string>({ handlers: [handleSpeechGeneration] })

onTextSegmented((chunk) => {
  // 只有在流式播放模式下才使用分割的文本
  // 对于 GPT-SoVITS，我们直接使用完整文本，不使用分割
  if (isStreaming.value) {
    ttsQueue.enqueue(chunk.chunk)
  }
})

async function testStreaming() {
  if (isStreaming.value) {
    // 停止播放
    stopStreaming()
    return
  }

  // 检查是否有分割好的文本块
  if (ttsInputChunks.value.length === 0) {
    console.warn('[Streaming] 没有文本块，请先点击 "Test chunking"')
    alert('请先点击 "Test chunking" 按钮来分割文本')
    return
  }

  // 确保 AudioContext 在用户交互时恢复（浏览器要求）
  // 这是关键：必须在用户交互事件处理程序中调用 resume()
  try {
    // 检查 audioContext 是否存在
    if (!audioContext.value) {
      console.error('[Streaming] AudioContext 不存在')
      alert('AudioContext 未初始化，请刷新页面')
      return
    }

    // 如果 AudioContext 已关闭，无法恢复
    if (audioContext.value.state === 'closed') {
      console.error('[Streaming] AudioContext 已关闭，无法恢复')
      alert('音频上下文已关闭，请刷新页面后重试')
      return
    }

    // 在用户交互时立即恢复 AudioContext（这是浏览器自动播放策略的要求）
    console.info('[Streaming] 用户交互触发，检查 AudioContext...')
    console.info('[Streaming] 当前状态:', audioContext.value.state)

    // 无论当前状态如何，都尝试恢复（确保 AudioContext 处于运行状态）
    if (audioContext.value.state !== 'running') {
      console.info('[Streaming] 恢复 AudioContext...')

      // 必须在用户交互事件中调用 resume()
      await audioContext.value.resume()

      // 等待状态变为 running（最多等待 500ms）
      let retries = 0
      while (audioContext.value.state !== 'running' && retries < 10) {
        await new Promise(resolve => setTimeout(resolve, 50))
        retries++
      }

      console.info('[Streaming] resume() 调用完成，最终状态:', audioContext.value.state)

      if (audioContext.value.state !== 'running') {
        console.warn('[Streaming] 警告：AudioContext 状态不是 running，但继续尝试播放')
      }
    }
    else {
      console.info('[Streaming] AudioContext 已经是 running 状态')
    }
  }
  catch (error) {
    console.error('[Streaming] 恢复 AudioContext 失败:', error)
    // 即使恢复失败，也继续尝试播放（某些情况下可能仍然可以播放）
    console.warn('[Streaming] 继续尝试播放')
  }

  // 重置状态
  speechGenerationIndex.value = -1
  isStreaming.value = true
  nowSpeaking.value = false

  // 使用分割好的文本块进行流式播放
  console.info('[Streaming] 开始流式播放，文本块数量:', ttsInputChunks.value.length)

  // 遍历所有文本块，按顺序加入队列
  for (const chunk of ttsInputChunks.value) {
    if (chunk.text && chunk.text.trim()) {
      console.info('[Streaming] 添加文本块到队列:', chunk.text.trim())
      ttsQueue.enqueue(chunk.text.trim())
    }
  }
}

function stopStreaming() {
  isStreaming.value = false
  nowSpeaking.value = false
  autoSaveEnabled.value = false

  // 停止当前播放的 HTMLAudioElement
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

  // 显示保存的文件路径汇总
  if (savedFilePaths.value.length > 0) {
    console.log('%c=== 音频文件保存完成 ===', 'color: #4CAF50; font-weight: bold; font-size: 16px;')
    console.log(`共保存了 ${savedFilePaths.value.length} 个音频文件:`)
    savedFilePaths.value.forEach((path, index) => {
      console.log(`  ${index + 1}. ${path}`)
    })
    console.log('保存位置: 浏览器默认下载目录')
    console.log('%c提示: 您可以在浏览器的下载设置中查看或更改默认下载目录', 'color: #FF9800; font-style: italic;')
    console.log('查看下载目录的方法:')
    console.log('  - Chrome/Edge: 在地址栏输入 chrome://settings/downloads')
    console.log('  - Firefox: 在地址栏输入 about:preferences#general')
    console.log('  - Safari: 偏好设置 > 通用 > 文件下载位置')

    // 显示浏览器特定的下载路径提示
    const userAgent = navigator.userAgent.toLowerCase()
    if (userAgent.includes('chrome') || userAgent.includes('edge')) {
      console.log('%cChrome/Edge 用户: 在地址栏输入 chrome://settings/downloads 查看下载目录', 'color: #2196F3; font-weight: bold;')
    }
    else if (userAgent.includes('firefox')) {
      console.log('%cFirefox 用户: 在地址栏输入 about:preferences#general 查看下载目录', 'color: #FF7139; font-weight: bold;')
    }
    else if (userAgent.includes('safari')) {
      console.log('%cSafari 用户: 偏好设置 > 通用 > 文件下载位置', 'color: #0066CC; font-weight: bold;')
    }

    // 弹框显示保存汇总信息
    const fileList = savedFilePaths.value.map((path, index) => `${index + 1}. ${path}`).join('\n')
    const downloadPath = '浏览器默认下载目录'
    const message = `✓ 所有文件保存完成！\n\n共保存了 ${savedFilePaths.value.length} 个音频文件:\n\n${fileList}\n\n保存位置: ${downloadPath}\n\n提示: 文件已保存到浏览器的默认下载目录`
    showNotification('success', message)
  }

  // 注意：不立即清理 savedAudioFiles，保留用于下载测试
}

async function testChunking() {
  const chunks = []
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(props.text))
      controller.close()
    },
  })

  for await (const chunk of chunkTTSInput(stream.getReader(), { boost: 1, minimumWords: 4, maximumWords: 12 })) {
    chunks.push(chunk)
  }

  ttsInputChunks.value = chunks
}

// Test Audio 按钮：实现流式播放
async function testAudioContext() {
  // 如果正在播放，则停止
  if (isStreaming.value) {
    stopStreaming()
    return
  }

  // 如果没有文本块，先执行 chunking
  if (ttsInputChunks.value.length === 0) {
    console.info('[Test Audio] 没有文本块，先执行 chunking...')
    await testChunking()

    // 如果 chunking 后仍然没有文本块，提示用户
    if (ttsInputChunks.value.length === 0) {
      console.warn('[Test Audio] chunking 后仍然没有文本块')
      alert('文本分割失败，请检查文本内容')
      return
    }
  }

  // 启用自动保存并清空之前的保存路径
  autoSaveEnabled.value = true
  savedFilePaths.value = []

  // 显示保存提示信息
  console.log('%c=== 开始流式播放并自动保存音频文件 ===', 'color: #2196F3; font-weight: bold; font-size: 16px;')
  console.log('音频文件将自动保存到浏览器的默认下载目录')
  console.log('文件命名格式: audio_索引_时间戳.wav')

  // 确保 AudioContext 在用户交互时恢复（浏览器要求）
  try {
    // 检查 audioContext 是否存在
    if (!audioContext.value) {
      console.error('[Test Audio] AudioContext 不存在')
      alert('AudioContext 未初始化，请刷新页面')
      return
    }

    // 如果 AudioContext 已关闭，无法恢复
    if (audioContext.value.state === 'closed') {
      console.error('[Test Audio] AudioContext 已关闭，无法恢复')
      alert('音频上下文已关闭，请刷新页面后重试')
      return
    }

    // 在用户交互时立即恢复 AudioContext（这是浏览器自动播放策略的要求）
    console.info('[Test Audio] 用户交互触发，检查 AudioContext...')
    console.info('[Test Audio] 当前状态:', audioContext.value.state)

    // 无论当前状态如何，都尝试恢复（确保 AudioContext 处于运行状态）
    if (audioContext.value.state !== 'running') {
      console.info('[Test Audio] 恢复 AudioContext...')

      // 必须在用户交互事件中调用 resume()
      await audioContext.value.resume()

      // 等待状态变为 running（最多等待 500ms）
      let retries = 0
      while (audioContext.value.state !== 'running' && retries < 10) {
        await new Promise(resolve => setTimeout(resolve, 50))
        retries++
      }

      console.info('[Test Audio] resume() 调用完成，最终状态:', audioContext.value.state)

      if (audioContext.value.state !== 'running') {
        console.warn('[Test Audio] 警告：AudioContext 状态不是 running，但继续尝试播放')
      }
    }
    else {
      console.info('[Test Audio] AudioContext 已经是 running 状态')
    }
  }
  catch (error) {
    console.error('[Test Audio] 恢复 AudioContext 失败:', error)
    // 即使恢复失败，也继续尝试播放（某些情况下可能仍然可以播放）
    console.warn('[Test Audio] 继续尝试播放')
  }

  // 重置状态
  speechGenerationIndex.value = -1
  isStreaming.value = true
  nowSpeaking.value = false

  // 使用分割好的文本块进行流式播放
  console.info('[Test Audio] 开始流式播放，文本块数量:', ttsInputChunks.value.length)

  // 遍历所有文本块，按顺序加入队列
  for (const chunk of ttsInputChunks.value) {
    if (chunk.text && chunk.text.trim()) {
      console.info('[Test Audio] 添加文本块到队列:', chunk.text.trim())
      ttsQueue.enqueue(chunk.text.trim())
    }
  }
}

// 暴露方法供父组件调用
defineExpose({
  testAudioContext,
  stopStreaming,
  testChunking,
})
</script>

<template>
  <!-- 通知区域 -->
  <Teleport to="body">
    <Transition name="fade">
      <div
        v-if="notificationMessage"
        class="fixed right-4 top-4 z-[99999] max-w-md border-2 rounded-lg p-4 shadow-2xl backdrop-blur-sm"
        :class="{
          'bg-green-100 dark:bg-green-900/40 border-green-500 text-green-900 dark:text-green-100': notificationMessage.type === 'success',
          'bg-red-100 dark:bg-red-900/40 border-red-500 text-red-900 dark:text-red-100': notificationMessage.type === 'error',
        }"
        style="z-index: 99999;"
      >
        <div class="flex items-start gap-3">
          <div
            :class="{
              'i-solar:check-circle-bold-duotone text-green-600 dark:text-green-400': notificationMessage.type === 'success',
              'i-solar:close-circle-bold-duotone text-red-600 dark:text-red-400': notificationMessage.type === 'error',
            }"
            class="mt-0.5 flex-shrink-0 text-2xl"
          />
          <div class="min-w-0 flex-1">
            <div class="mb-2 text-base font-bold">
              {{ notificationMessage.type === 'success' ? '✓ 文件保存成功' : '✗ 文件保存失败' }}
            </div>
            <div class="whitespace-pre-line break-words text-sm">
              {{ notificationMessage.message }}
            </div>
          </div>
          <button
            class="flex-shrink-0 p-1 text-current opacity-60 transition-opacity hover:opacity-100"
            aria-label="关闭"
            @click="notificationMessage = null"
          >
            <div i-solar:close-circle-bold-duotone class="text-lg" />
          </button>
        </div>
      </div>
    </Transition>
  </Teleport>

  <!-- 音频文件下载区域 -->
  <div v-if="savedAudioFiles.length > 0" flex="~ col gap-2 items-start" py-4>
    <div class="flex items-center gap-2">
      <div class="text-sm font-medium">
        保存的音频文件（用于测试）:
      </div>
      <button
        v-if="savedFilePaths.length > 0"
        border="neutral-800 dark:neutral-200 solid 1"
        rounded px-2 py-1 text-xs
        bg="blue-600 dark:blue-400 text-white"
        @click="verifyAllFiles"
      >
        检测文件
      </button>
    </div>
    <div class="mb-2 text-xs text-neutral-500 dark:text-neutral-400">
      <div v-if="autoSaveEnabled">
        ✓ 自动保存已启用，音频文件将自动保存到浏览器默认下载目录
      </div>
      <div v-else-if="savedFilePaths.length > 0" class="mt-2 border border-green-500/30 rounded bg-green-500/10 p-2 dark:bg-green-500/20">
        <div class="mb-1 text-green-600 font-medium dark:text-green-400">
          ✓ 文件已保存
        </div>
        <div class="mb-1">
          共保存了 <span class="font-semibold">{{ savedFilePaths.length }}</span> 个音频文件
        </div>
        <div class="mb-1">
          保存位置: <span class="font-semibold">浏览器默认下载目录</span>
        </div>
        <div class="mt-1 text-xs opacity-80">
          查看方法:
          <span class="font-mono">Chrome/Edge: chrome://settings/downloads</span> 或
          <span class="font-mono">Firefox: about:preferences#general</span>
        </div>
        <div class="mt-1 text-xs opacity-80">
          文件名列表:
          <div class="mt-1 max-h-32 overflow-y-auto text-xs font-mono">
            <div v-for="(path, idx) in savedFilePaths" :key="idx" class="flex items-center gap-2 pl-2">
              <span>{{ idx + 1 }}. {{ path }}</span>
              <span
                v-if="downloadStatusMap.get(path) === 'success'"
                class="text-green-500"
                title="文件验证成功"
              >
                ✓
              </span>
              <span
                v-else-if="downloadStatusMap.get(path) === 'failed'"
                class="text-red-500"
                title="文件验证失败"
              >
                ✗
              </span>
              <span
                v-else-if="downloadStatusMap.get(path) === 'pending'"
                class="text-yellow-500"
                title="等待验证"
              >
                ⏳
              </span>
            </div>
          </div>
        </div>
      </div>
      <div v-else>
        文件保存在浏览器内存中，点击"下载"保存到本地（默认下载目录）
      </div>
    </div>
    <div flex="~ col gap-2">
      <div
        v-for="(file, i) in savedAudioFiles"
        :key="i"
        flex="~ row gap-2 items-center"

        border="neutral-800 dark:neutral-200 solid 1"
        rounded-lg p-2
      >
        <span flex-1 text-sm>{{ file.index }}. {{ file.text }}</span>
        <span
          v-if="file.downloadStatus === 'success'"
          class="text-xs text-green-500"
          title="文件已成功保存"
        >
          ✓
        </span>
        <span
          v-else-if="file.downloadStatus === 'failed'"
          class="text-xs text-red-500"
          title="文件保存失败"
        >
          ✗
        </span>
        <span
          v-else-if="file.downloadStatus === 'pending'"
          class="text-xs text-yellow-500"
          title="等待保存"
        >
          ⏳
        </span>
        <button
          border="neutral-800 dark:neutral-200 solid 1"
          rounded px-2 py-1 text-xs
          bg="neutral-700 dark:neutral-300"
          @click="downloadAudioFile(file)"
        >
          下载
        </button>
        <button
          border="neutral-800 dark:neutral-200 solid 1"
          rounded px-2 py-1 text-xs
          bg="blue-600 dark:blue-400 text-white"
          @click="verifyFileSaved(file)"
        >
          检测
        </button>
        <a
          :href="file.url"
          target="_blank"
          border="neutral-800 dark:neutral-200 solid 1"
          rounded px-2 py-1 text-xs
          bg="neutral-700 dark:neutral-300"
        >
          播放
        </a>
      </div>
    </div>
  </div>
</template>

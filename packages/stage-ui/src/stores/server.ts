import { Client } from '@proj-airi/server-sdk'
import { defineStore } from 'pinia'
import { onMounted, ref } from 'vue'

export const useServerStore = defineStore('server', () => {
  const server = ref<Client>()

  onMounted(() => {
    server.value = new Client({
      name: 'stage-web',
      autoConnect: false,
      autoReconnect: false, // 禁用自动重连，避免大量连接尝试
      maxReconnectAttempts: 0, // 不重试
      onError: (error) => {
        console.warn('[Server] WebSocket 连接错误:', error)
      },
    })
  })

  function connect() {
    server.value?.connect()
  }

  return {
    server,
    connect,
  }
})

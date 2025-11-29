import type { Plugin } from 'vite'
import type { IncomingMessage, ServerResponse } from 'node:http'
import http from 'node:http'
import https from 'node:https'
import { URL } from 'node:url'

/**
 * Vite 插件：动态代理 GPT-SoVITS 请求
 * 支持格式：/api/gpt-sovits/目标地址/端口号/路径
 */
export function dynamicGptSovitsProxy(): Plugin {
  return {
    name: 'dynamic-gpt-sovits-proxy',
    configureServer(server) {
      // 使用通用中间件，手动检查路径
      server.middlewares.use((req: IncomingMessage, res: ServerResponse, next: () => void) => {
        // 检查是否是 GPT-SoVITS 代理请求
        // 格式：/api/gpt-sovits/目标地址/端口号/路径
        // 例如：/api/gpt-sovits/103.231.86.148/9880/tts
        if (!req.url?.startsWith('/api/gpt-sovits/')) {
          return next()
        }

        const match = req.url.match(/^\/api\/gpt-sovits\/([^/]+)\/(\d+)(\/.*)$/)
        if (!match) {
          console.warn(`[Dynamic Proxy] 无法解析路径: ${req.url}`)
          return next()
        }

        const [, targetHost, port, restPath] = match
        // 检测端口号决定使用 http 还是 https
        // 如果端口是 9889，通常使用 HTTPS；如果是 9880，使用 HTTP
        const useHttps = parseInt(port) >= 9889
        const protocol = useHttps ? 'https' : 'http'
        const target = `${protocol}://${targetHost}:${port}`

        console.log(`[Dynamic Proxy] ${req.method} ${req.url} -> ${target}${restPath}`)

        // 保存原始 URL 用于日志
        const originalUrl = req.url

        // 处理 OPTIONS 预检请求（CORS）
        if (req.method === 'OPTIONS') {
          res.writeHead(200, {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type, Accept',
            'Access-Control-Max-Age': '86400', // 24 小时
          })
          res.end()
          return
        }

        // 构建目标路径（包含查询参数）
        // restPath 已经包含了路径和查询参数，直接使用
        // 例如：/tts?text=... 或 /tts
        const targetPath = restPath

        console.log(`[Proxy] Request: ${req.method} ${originalUrl} -> ${target}${targetPath}`)

        // 使用 Node.js 原生模块手动实现代理，避免 http-proxy-middleware 的 HTTP/2 伪头部问题
        const client = useHttps ? https : http

        // 准备请求选项
        const options = {
          hostname: targetHost,
          port: parseInt(port),
          path: targetPath,
          method: req.method,
          headers: {
            ...req.headers,
            host: `${targetHost}:${port}`, // 设置正确的 host 头
          },
          // 对于 HTTPS，忽略证书验证
          ...(useHttps ? { rejectUnauthorized: false } : {}),
        }

        // 移除可能存在的无效头部和不需要的头部
        delete (options.headers as any)[':path']
        delete (options.headers as any)[':method']
        delete (options.headers as any)[':authority']
        delete (options.headers as any)[':scheme']
        delete (options.headers as any)['connection']
        delete (options.headers as any)['upgrade']

        // 创建代理请求
        const proxyReq = client.request(options, (proxyRes) => {
          // 添加 CORS 头（必须在所有响应头之前设置）
          const headers: Record<string, string | string[] | undefined> = {
            ...proxyRes.headers,
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type, Accept',
            'Access-Control-Expose-Headers': '*',
          }

          // 移除可能冲突的头部
          delete headers['access-control-allow-origin']
          delete headers['access-control-allow-methods']
          delete headers['access-control-allow-headers']

          // 移除 HTTP/1.1 特定的头部（HTTP/2 不允许这些头部）
          // 这些头部会导致 ERR_HTTP2_INVALID_CONNECTION_HEADERS 错误
          delete headers['transfer-encoding']
          delete headers['connection']
          delete headers['upgrade']
          delete headers['keep-alive']
          delete headers['proxy-connection']

          // 设置响应头
          res.writeHead(proxyRes.statusCode || 200, headers)

          console.log(`[Proxy] Response: ${proxyRes.statusCode} ${originalUrl} -> ${target}${targetPath}`)

          // 转发响应体
          proxyRes.pipe(res)
        })

        // 处理错误
        proxyReq.on('error', (err) => {
          console.error('[Proxy] Error:', err)
          if (!res.headersSent) {
            res.writeHead(500, {
              'Content-Type': 'text/plain',
              'Access-Control-Allow-Origin': '*',
              'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
              'Access-Control-Allow-Headers': 'Content-Type, Accept',
            })
            res.end('Proxy error: ' + err.message)
          }
        })

        // 处理请求中断
        req.on('close', () => {
          if (!proxyReq.destroyed) {
            proxyReq.destroy()
          }
        })

        res.on('close', () => {
          if (!proxyReq.destroyed) {
            proxyReq.destroy()
          }
        })

        // 转发请求体（如果有）
        req.pipe(proxyReq)
      })
    },
  }
}


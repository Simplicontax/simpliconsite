import type { Plugin } from 'vite'
import { generate } from './dialogue'
import { validDialogue } from '../src/assistant/language'

// Dev only. The public build has no model endpoint, prompts or provider credentials.
export function localAssistant(): Plugin {
  return {
    name: 'simplicon-local-assistant',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/__assistant/chat', async (req, res) => {
        const host = req.headers.host ?? ''
        if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '') ||
            !/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host) || req.headers.origin !== 'http://' + host ||
            req.method !== 'POST' || req.headers['content-type'] !== 'application/json') {
          res.writeHead(403).end()
          return
        }
        res.setHeader('Cache-Control', 'no-store')
        res.setHeader('Content-Type', 'application/json')
        const controller = new AbortController()
        const timeout = setTimeout(() => controller.abort(), 26000)
        res.on('close', () => controller.abort())
        try {
          let body = ''
          for await (const chunk of req) {
            body += chunk
            if (body.length > 9000) return void res.writeHead(413).end()
          }
          const input: unknown = JSON.parse(body)
          if (!validDialogue(input)) return void res.writeHead(400).end()
          const output = await generate(input, controller.signal)
          res.end(JSON.stringify(output))
        } catch {
          res.writeHead(503).end()
        } finally {
          clearTimeout(timeout)
        }
      })
    }
  }
}

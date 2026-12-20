import { extname, normalize, resolve, sep } from 'node:path'
import { existsSync, readFileSync } from 'node:fs'
import { execSync } from 'node:child_process'
import { createLogger, defineConfig } from 'vite'
import { devtools } from '@tanstack/devtools-vite'
import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import viteReact from '@vitejs/plugin-react'
import viteTsConfigPaths from 'vite-tsconfig-paths'
import tailwindcss from '@tailwindcss/vite'
import { nitro } from 'nitro/vite'
import { dataPath } from './src/server/data-dir'
import type { Plugin, Rollup } from 'vite'

const CONTENT_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.zip': 'application/zip',
  '.bin': 'application/octet-stream',
}

function serveDataFiles(): Plugin {
  return {
    name: 'serve-data-files',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (!req.url) return next()

        const url = new URL(req.url, 'http://localhost')
        const pathname = url.pathname

        let basePath: string | null = null
        let relativePath: string | null = null

        if (pathname.startsWith('/api/images/')) {
          basePath = resolve(dataPath('./data/images'))
          relativePath = pathname.slice('/api/images/'.length)
        } else if (pathname.startsWith('/api/thumbnails/')) {
          basePath = resolve(dataPath('./data/thumbnails'))
          relativePath = pathname.slice('/api/thumbnails/'.length)
        } else if (pathname.startsWith('/api/tag-images/')) {
          basePath = resolve(dataPath('./data/tag-images'))
          relativePath = pathname.slice('/api/tag-images/'.length)
        } else if (pathname.startsWith('/api/bundle-previews/')) {
          basePath = resolve(dataPath('./data/bundle-previews'))
          relativePath = pathname.slice('/api/bundle-previews/'.length)
        } else if (pathname.startsWith('/api/style-previews/')) {
          basePath = resolve(dataPath('./data/style-previews'))
          relativePath = pathname.slice('/api/style-previews/'.length)
        } else if (pathname.startsWith('/api/agent-attachments/')) {
          basePath = resolve(dataPath('./data/agent-attachments'))
          relativePath = pathname.slice('/api/agent-attachments/'.length)
        } else if (pathname.startsWith('/api/lora-thumbs/')) {
          basePath = resolve(dataPath('./data/lora-thumbs'))
          relativePath = pathname.slice('/api/lora-thumbs/'.length)
        } else if (pathname.startsWith('/api/references/')) {
          basePath = resolve(dataPath('./data/references'))
          relativePath = pathname.slice('/api/references/'.length)
        } else if (pathname.startsWith('/api/downloads/')) {
          basePath = resolve(dataPath('./data/downloads'))
          relativePath = pathname.slice('/api/downloads/'.length)
        }

        if (!basePath || !relativePath) return next()

        const filePath = resolve(
          basePath,
          normalize(decodeURIComponent(relativePath)),
        )

        if (filePath !== basePath && !filePath.startsWith(basePath + sep)) {
          res.statusCode = 403
          res.end('Forbidden')
          return
        }

        if (!existsSync(filePath)) {
          res.statusCode = 404
          res.end('Not found')
          return
        }

        const data = readFileSync(filePath)
        const isZip = filePath.endsWith('.zip')
        res.setHeader(
          'Content-Type',
          CONTENT_TYPES[extname(filePath).toLowerCase()] ??
            'application/octet-stream',
        )
        if (isZip) {
          const filename = relativePath.split('/').pop() ?? 'download.zip'
          res.setHeader(
            'Content-Disposition',
            `attachment; filename="${filename}"`,
          )
        } else {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
        }
        res.end(data)
      })
    },
  }
}

function getAppVersion(): string {
  try {
    return execSync('git describe --tags --abbrev=0', {
      encoding: 'utf-8',
    }).trim()
  } catch {
    return 'dev'
  }
}

// Harmless build noise: "use client" directives in libraries, unused imports
// inside framework packages, and the codes nitro itself ignores
const IGNORED_WARNINGS = new Set([
  'MODULE_LEVEL_DIRECTIVE',
  'UNUSED_EXTERNAL_IMPORT',
  'EVAL',
  'CIRCULAR_DEPENDENCY',
  'THIS_IS_UNDEFINED',
  'EMPTY_BUNDLE',
])

function ignoreBuildWarnings(
  warning: Rollup.RollupLog,
  warn: (w: Rollup.RollupLog) => void,
) {
  if (warning.code && IGNORED_WARNINGS.has(warning.code)) return
  warn(warning)
}

// Server function files import node built-ins that the client build stubs out
const logger = createLogger()
const loggerWarn = logger.warn
logger.warn = (msg, options) => {
  if (msg.includes('has been externalized for browser compatibility')) return
  loggerWarn(msg, options)
}

const config = defineConfig({
  customLogger: logger,
  define: {
    __APP_VERSION__: JSON.stringify(getAppVersion()),
  },
  server: {
    host: '0.0.0.0',
  },
  build: {
    // Single local app: large chunks are expected
    chunkSizeWarningLimit: 3000,
    rollupOptions: { onwarn: ignoreBuildWarnings },
  },
  plugins: [
    serveDataFiles(),
    devtools(),
    nitro({
      handlers: [
        {
          route: '',
          middleware: true,
          handler: './src/server/api/data-files.ts',
        },
      ],
      rollupConfig: {
        onwarn: ignoreBuildWarnings,
        // native onnxruntime-node must stay a real node_modules dependency
        external: ["@huggingface/transformers"],
      },
    }),
    // this is the plugin that enables path aliases
    viteTsConfigPaths({
      projects: ['./tsconfig.json'],
    }),
    tailwindcss(),
    tanstackStart(),
    viteReact(),
  ],
})

export default config

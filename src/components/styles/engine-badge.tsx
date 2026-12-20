import type { StyleEngine } from '@/lib/style-bundles'
import { cn } from '@/lib/utils'

/** Small engine tag (NovelAI / ComfyUI) */
export function EngineBadge({ engine }: { engine: StyleEngine }) {
  return (
    <span
      data-style-engine-badge={engine}
      className={cn(
        'inline-flex h-4 shrink-0 items-center rounded px-1 text-[10px] leading-none font-medium',
        engine === 'comfyui'
          ? 'bg-sky-500/15 text-sky-300'
          : 'bg-primary/15 text-primary',
      )}
    >
      {engine === 'comfyui' ? 'ComfyUI' : 'NovelAI'}
    </span>
  )
}

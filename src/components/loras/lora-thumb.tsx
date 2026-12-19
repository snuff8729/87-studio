import { HugeiconsIcon } from '@hugeicons/react'
import { PuzzleIcon } from '@hugeicons/core-free-icons'
import { cn } from '@/lib/utils'

/** LoRA thumbnail (cached webp URL) or an icon tile. */
export function LoraThumb({
  url,
  className,
}: {
  url: string | null | undefined
  className?: string
}) {
  return (
    <span
      className={cn(
        'flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-md bg-secondary/60',
        className,
      )}
    >
      {url ? (
        <img
          src={url}
          alt=""
          loading="lazy"
          className="size-full object-cover"
        />
      ) : (
        <HugeiconsIcon
          icon={PuzzleIcon}
          className="size-1/2 text-muted-foreground/60"
        />
      )}
    </span>
  )
}

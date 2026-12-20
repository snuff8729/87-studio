import { HugeiconsIcon } from '@hugeicons/react'
import { PaintBrush02Icon } from '@hugeicons/core-free-icons'
import { cn } from '@/lib/utils'

/**
 * Style thumbnail: chosen image → uploaded preview → brush icon. Size via
 * `className` (default size-8); the icon shrinks with small tiles.
 */
export function StyleThumb({
  url,
  className,
}: {
  url: string | null | undefined
  className?: string
}) {
  return (
    <span
      className={cn(
        'flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-md bg-secondary',
        className,
      )}
    >
      {url ? (
        <img
          src={url}
          alt=""
          className="size-full object-cover"
          loading="lazy"
        />
      ) : (
        <HugeiconsIcon
          icon={PaintBrush02Icon}
          className="size-1/2 max-h-4 max-w-4 text-muted-foreground/40"
        />
      )}
    </span>
  )
}

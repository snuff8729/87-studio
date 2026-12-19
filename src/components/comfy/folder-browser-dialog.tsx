import { useEffect, useState } from 'react'
import { HugeiconsIcon } from '@hugeicons/react'
import {
  ArrowUp01Icon,
  Folder01Icon,
  HardDriveIcon,
  Loading03Icon,
} from '@hugeicons/core-free-icons'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { ScrollArea } from '@/components/ui/scroll-area'
import { browseServerFolders } from '@/server/functions/comfy'
import { useTranslation } from '@/lib/i18n'

type Listing = Awaited<ReturnType<typeof browseServerFolders>>

function baseName(p: string): string {
  const trimmed = p.replace(/[\\/]+$/, '')
  const parts = trimmed.split(/[\\/]/)
  return parts[parts.length - 1] || p
}

/**
 * Server-side folder picker for the ComfyUI folder (spec §2.1 "찾아보기"):
 * the browser file picker can't give a path, so the server lists drives
 * and folders.
 */
export function FolderBrowserDialog({
  open,
  onOpenChange,
  initialPath,
  onSelect,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  initialPath: string
  onSelect: (path: string) => void
}) {
  const { t } = useTranslation()
  const [listing, setListing] = useState<Listing | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(false)

  async function load(path: string, fallback = true) {
    setLoading(true)
    setError(false)
    try {
      setListing(await browseServerFolders({ data: { path } }))
    } catch {
      if (fallback && path) {
        // a typed path that doesn't exist: start from the drive list / root
        try {
          setListing(await browseServerFolders({ data: {} }))
        } catch {
          setError(true)
        }
      } else setError(true)
    }
    setLoading(false)
  }

  useEffect(() => {
    if (open) void load(initialPath.trim())
    // only when opened
  }, [open])

  const atDrives = listing?.path === ''

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg" data-folder-browser>
        <DialogHeader>
          <DialogTitle>{t('comfy.folderBrowser.title')}</DialogTitle>
          <DialogDescription>{t('comfy.dirHint')}</DialogDescription>
        </DialogHeader>
        <div className="min-w-0 space-y-2">
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="icon-sm"
              disabled={loading || listing?.parent == null}
              onClick={() =>
                listing?.parent != null && load(listing.parent, false)
              }
              aria-label={t('comfy.folderBrowser.up')}
              title={t('comfy.folderBrowser.up')}
              data-folder-up
            >
              <HugeiconsIcon icon={ArrowUp01Icon} className="size-4" />
            </Button>
            <div
              className="min-w-0 flex-1 truncate rounded-md bg-muted/50 px-2 py-1 font-mono text-xs"
              title={listing?.path || undefined}
              data-folder-current
            >
              {atDrives ? t('comfy.folderBrowser.drives') : listing?.path}
            </div>
            {loading && (
              <HugeiconsIcon
                icon={Loading03Icon}
                className="size-4 shrink-0 animate-spin text-muted-foreground"
              />
            )}
          </div>
          <ScrollArea className="h-[min(50vh,360px)] rounded-md border">
            <ul className="p-1">
              {error && (
                <li className="px-2 py-6 text-center text-xs text-destructive">
                  {t('comfy.folderBrowser.cannotRead')}
                </li>
              )}
              {!error && listing && listing.dirs.length === 0 && (
                <li className="px-2 py-6 text-center text-xs text-muted-foreground">
                  {t('comfy.folderBrowser.empty')}
                </li>
              )}
              {!error &&
                listing?.dirs.map((d) => (
                  <li key={d}>
                    <button
                      type="button"
                      className="flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-sm hover:bg-secondary/60 md:py-1.5"
                      onClick={() => load(d, false)}
                      title={d}
                      data-folder-item={d}
                    >
                      <HugeiconsIcon
                        icon={atDrives ? HardDriveIcon : Folder01Icon}
                        className="size-4 shrink-0 text-muted-foreground"
                      />
                      <span className="truncate">
                        {atDrives ? d : baseName(d)}
                      </span>
                    </button>
                  </li>
                ))}
            </ul>
          </ScrollArea>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t('common.cancel')}
          </Button>
          <Button
            disabled={!listing || atDrives || loading}
            onClick={() => {
              if (!listing?.path) return
              onSelect(listing.path)
              onOpenChange(false)
            }}
            data-folder-select
          >
            {t('comfy.folderBrowser.select')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

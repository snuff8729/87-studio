import { useMemo, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { toast } from 'sonner'
import { HugeiconsIcon } from '@hugeicons/react'
import {
  Alert02Icon,
  ArrowDown01Icon,
  FileImportIcon,
  Upload04Icon,
} from '@hugeicons/core-free-icons'
import type {
  MultiSlotMode,
  ParsedScenePack,
  SdStudioInputBundle,
} from '@/lib/sd-studio-import'
import { useTranslation } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  buildLibraryPieceOptions,
  parseSdStudioFile,
  readSdStudioFiles,
} from '@/lib/sd-studio-import'
import { importScenePacks } from '@/server/functions/import'

const MODE_STORAGE_KEY = '87studio-sdstudio-import:multiSlotMode'
const NORMALIZE_STORAGE_KEY = '87studio-sdstudio-import:normalizeEmphasis'

function loadSavedMultiSlotMode(): MultiSlotMode {
  if (typeof window === 'undefined') return 'expand'
  try {
    const saved = window.localStorage.getItem(MODE_STORAGE_KEY)
    if (saved === 'expand' || saved === 'wildcard' || saved === 'first') {
      return saved
    }
  } catch {
    // ignore storage errors
  }
  return 'expand'
}

function loadSavedNormalizeEmphasis(): boolean {
  if (typeof window === 'undefined') return true
  try {
    return window.localStorage.getItem(NORMALIZE_STORAGE_KEY) !== '0'
  } catch {
    return true
  }
}

interface ImportDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onImported: (packIds: Array<number>) => void
}

export function ImportDialog({
  open,
  onOpenChange,
  onImported,
}: ImportDialogProps) {
  const { t } = useTranslation()
  const [bundle, setBundle] = useState<SdStudioInputBundle | null>(null)
  const [selectedIndices, setSelectedIndices] = useState<Set<number>>(
    () => new Set(),
  )
  const [packNames, setPackNames] = useState<Record<number, string>>({})
  const [previewIndex, setPreviewIndex] = useState(0)
  const [multiSlotMode, setMultiSlotMode] = useState<MultiSlotMode>(
    loadSavedMultiSlotMode,
  )
  const [normalizeEmphasis, setNormalizeEmphasis] = useState<boolean>(
    loadSavedNormalizeEmphasis,
  )
  const [enabledPieces, setEnabledPieces] = useState<Set<string>>(
    () => new Set(),
  )
  const [piecesExpanded, setPiecesExpanded] = useState(false)
  const [importing, setImporting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const previewScrollRef = useRef<HTMLDivElement>(null)

  function reset() {
    setBundle(null)
    setSelectedIndices(new Set())
    setPackNames({})
    setPreviewIndex(0)
    setEnabledPieces(new Set())
    setPiecesExpanded(false)
    setError(null)
    setImporting(false)
    if (fileRef.current) fileRef.current.value = ''
  }

  function handleOpenChange(next: boolean) {
    if (!next) reset()
    onOpenChange(next)
  }

  function handleModeChange(next: MultiSlotMode) {
    setMultiSlotMode(next)
    try {
      window.localStorage.setItem(MODE_STORAGE_KEY, next)
    } catch {
      // ignore storage errors
    }
  }

  function handleNormalizeChange(next: boolean) {
    setNormalizeEmphasis(next)
    try {
      window.localStorage.setItem(NORMALIZE_STORAGE_KEY, next ? '1' : '0')
    } catch {
      // ignore storage errors
    }
  }

  async function handleFiles(e: React.ChangeEvent<HTMLInputElement>) {
    const fileList = e.target.files
    if (!fileList || fileList.length === 0) return
    setError(null)

    try {
      const inputs = await Promise.all(
        Array.from(fileList).map(async (f) => ({
          name: f.name,
          bytes: new Uint8Array(await f.arrayBuffer()),
        })),
      )
      const result = readSdStudioFiles(inputs)

      if (
        result.packs.length === 0 &&
        result.libraries.length === 0 &&
        result.errors.length > 0
      ) {
        setError(result.errors[0].message)
        setBundle(null)
        return
      }

      const initialSelected = new Set(result.packs.map((_, idx) => idx))
      const initialNames: Record<number, string> = {}
      result.packs.forEach((p, idx) => {
        initialNames[idx] = p.defaultName
      })

      const { options, defaultEnabled } = buildLibraryPieceOptions(
        result.packs,
        result.libraries,
      )

      setBundle(result)
      setSelectedIndices(initialSelected)
      setPackNames(initialNames)
      setPreviewIndex(0)
      setEnabledPieces(defaultEnabled)
      // Auto-expand library pieces only if there are external or character/outfit pieces to inspect
      setPiecesExpanded(
        options.some((o) => o.source === 'external' || o.isCharacterOrOutfit),
      )
    } catch (err) {
      setError(err instanceof Error ? err.message : t('import.importFailed'))
      setBundle(null)
    }
  }

  const libraryMeta = useMemo(() => {
    if (!bundle || bundle.packs.length === 0) {
      return {
        options: [],
        extraLibrariesMap: {},
      }
    }
    return buildLibraryPieceOptions(bundle.packs, bundle.libraries)
  }, [bundle])

  const parsedByIndex = useMemo(() => {
    const map = new Map<number, ParsedScenePack>()
    if (!bundle) return map
    bundle.packs.forEach((pack, idx) => {
      try {
        map.set(
          idx,
          parseSdStudioFile(pack.raw, {
            fallbackName: pack.defaultName,
            multiSlotMode,
            extraLibraries: libraryMeta.extraLibrariesMap,
            enabledLibraryPieces:
              libraryMeta.options.length > 0 ? enabledPieces : undefined,
            normalizeEmphasis,
          }),
        )
      } catch {
        // pack already validated during inspection
      }
    })
    return map
  }, [bundle, multiSlotMode, libraryMeta, enabledPieces, normalizeEmphasis])

  const selectedPacks = useMemo(() => {
    if (!bundle) return []
    return bundle.packs
      .map((pack, idx) => ({
        idx,
        pack,
        name: (packNames[idx] ?? pack.defaultName).trim(),
        parsed: parsedByIndex.get(idx),
      }))
      .filter((item) => selectedIndices.has(item.idx) && item.parsed != null)
  }, [bundle, packNames, parsedByIndex, selectedIndices])

  const hasMultiSlot = useMemo(() => {
    if (!bundle) return false
    return bundle.packs.some(
      (pack, idx) => selectedIndices.has(idx) && pack.hasMultiSlot,
    )
  }, [bundle, selectedIndices])

  const totals = useMemo(() => {
    let raw = 0
    let final = 0
    for (const item of selectedPacks) {
      raw += item.pack.rawSceneCount
      final += item.parsed?.scenes.length ?? 0
    }
    return { raw, final }
  }, [selectedPacks])

  const previewPack = bundle?.packs[previewIndex]
  const previewParsed = parsedByIndex.get(previewIndex)
  const previewScenes = previewParsed?.scenes ?? []

  const virtualizer = useVirtualizer({
    count: previewScenes.length,
    getScrollElement: () => previewScrollRef.current,
    estimateSize: () => 56,
    overscan: 8,
  })

  function togglePack(idx: number) {
    setSelectedIndices((prev) => {
      const next = new Set(prev)
      if (next.has(idx)) next.delete(idx)
      else next.add(idx)
      return next
    })
  }

  function togglePiece(key: string) {
    setEnabledPieces((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const canImport =
    !importing &&
    selectedPacks.length > 0 &&
    selectedPacks.every((item) => item.name.length > 0)

  async function handleImport() {
    if (!canImport) return
    setImporting(true)
    try {
      const payload = selectedPacks.map((item) => ({
        name: item.name,
        scenes: item.parsed!.scenes.map((s) => ({
          name: s.name,
          placeholders: JSON.stringify(s.placeholders),
          sortOrder: s.sortOrder,
        })),
      }))

      const created = await importScenePacks({ data: { packs: payload } })
      const totalScenes = payload.reduce((sum, p) => sum + p.scenes.length, 0)

      if (created.length > 1) {
        toast.success(
          t('import.importPacksSuccess', {
            packs: created.length,
            count: totalScenes,
          }),
        )
      } else {
        toast.success(t('import.importSuccess', { count: totalScenes }))
      }

      handleOpenChange(false)
      onImported(created.map((p) => p.id))
    } catch {
      toast.error(t('import.importFailed'))
      setImporting(false)
    }
  }

  const isMultiPack = (bundle?.packs.length ?? 0) > 1
  const isLibraryOnly =
    bundle != null && bundle.packs.length === 0 && bundle.libraries.length > 0
  const enabledPieceCount = libraryMeta.options.filter((o) =>
    enabledPieces.has(o.key),
  ).length

  const modeOptions: Array<{
    value: MultiSlotMode
    label: string
    desc: string
  }> = [
    {
      value: 'expand',
      label: t('import.multiSlotExpand'),
      desc: t('import.multiSlotExpandDesc'),
    },
    {
      value: 'wildcard',
      label: t('import.multiSlotWildcard'),
      desc: t('import.multiSlotWildcardDesc'),
    },
    {
      value: 'first',
      label: t('import.multiSlotFirst'),
      desc: t('import.multiSlotFirstDesc'),
    },
  ]

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        className={cn(
          'max-h-[85vh] overflow-hidden flex flex-col',
          bundle && bundle.packs.length > 0 ? 'sm:max-w-2xl' : 'sm:max-w-lg',
        )}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <HugeiconsIcon icon={FileImportIcon} className="size-5" />
            {t('import.title')}
          </DialogTitle>
        </DialogHeader>

        <div className="flex-1 min-h-0 overflow-y-auto space-y-4 pr-0.5">
          {/* File input (.json, .zip, multiple) */}
          <div>
            <input
              ref={fileRef}
              type="file"
              accept=".json,.zip"
              multiple
              onChange={handleFiles}
              className="hidden"
            />
            <Button
              variant="outline"
              className="w-full justify-center gap-2"
              onClick={() => fileRef.current?.click()}
            >
              <HugeiconsIcon icon={Upload04Icon} className="size-5" />
              {bundle
                ? t('import.chooseDifferentFile')
                : t('import.selectJsonFile')}
            </Button>
          </div>

          {error && <p className="text-sm text-destructive">{error}</p>}

          {/* Standalone library-only notice */}
          {isLibraryOnly && (
            <div className="rounded-lg border border-border bg-muted/30 p-3.5 space-y-2">
              <div className="flex items-center gap-2 text-sm font-medium">
                <HugeiconsIcon
                  icon={Alert02Icon}
                  className="size-4 text-muted-foreground shrink-0"
                />
                <span>{t('import.libraryOnlyTitle')}</span>
              </div>
              <p className="text-xs text-muted-foreground leading-relaxed">
                {t('import.libraryOnlyDesc')}
              </p>
              <div className="flex flex-wrap gap-1.5 pt-1">
                {bundle.libraries.map((lib, idx) => (
                  <Badge key={idx} variant="secondary">
                    {lib.library.name} ({lib.library.pieces.length})
                  </Badge>
                ))}
              </div>
            </div>
          )}

          {/* Skipped / errored entries in ZIP or multi-file */}
          {bundle && bundle.errors.length > 0 && bundle.packs.length > 0 && (
            <div className="rounded-lg border border-border bg-muted/20 px-3 py-2 text-xs text-muted-foreground space-y-1">
              <p className="font-medium">
                {t('import.skippedFiles', { count: bundle.errors.length })}
              </p>
              <ul className="list-disc pl-4 space-y-0.5">
                {bundle.errors.slice(0, 5).map((e, i) => (
                  <li key={i} className="truncate">
                    {e.sourcePath}: {e.message}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Packs loaded */}
          {bundle && bundle.packs.length > 0 && (
            <div className="space-y-4">
              {/* Single pack name input OR multi-pack checklist */}
              {!isMultiPack ? (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <label className="text-xs font-medium text-muted-foreground uppercase tracking-wider">
                      {t('import.packName')}
                    </label>
                    {bundle.packs[0].kind === 'scene-bundle' && (
                      <Badge variant="outline" className="text-[11px]">
                        {t('import.sceneBundleBadge')}
                      </Badge>
                    )}
                  </div>
                  <Input
                    value={packNames[0] ?? ''}
                    onChange={(e) =>
                      setPackNames((prev) => ({ ...prev, 0: e.target.value }))
                    }
                    className="rounded-lg"
                  />
                </div>
              ) : (
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-muted-foreground uppercase tracking-wider">
                    {t('import.packsToImport', {
                      selected: selectedIndices.size,
                      total: bundle.packs.length,
                    })}
                  </label>
                  <div className="rounded-lg border border-border max-h-44 overflow-y-auto divide-y divide-border/50">
                    {bundle.packs.map((pack, idx) => {
                      const checked = selectedIndices.has(idx)
                      const isPreviewed = previewIndex === idx
                      const parsed = parsedByIndex.get(idx)
                      const finalCount = parsed?.scenes.length ?? 0
                      return (
                        <div
                          key={pack.sourcePath + idx}
                          onClick={() => setPreviewIndex(idx)}
                          className={cn(
                            'flex items-center gap-2.5 px-3 py-2 cursor-pointer transition-colors',
                            isPreviewed ? 'bg-primary/10' : 'hover:bg-muted/40',
                          )}
                        >
                          <Checkbox
                            checked={checked}
                            onCheckedChange={() => togglePack(idx)}
                            onClick={(e) => e.stopPropagation()}
                            aria-label={packNames[idx] ?? pack.defaultName}
                          />
                          <Input
                            value={packNames[idx] ?? ''}
                            onChange={(e) =>
                              setPackNames((prev) => ({
                                ...prev,
                                [idx]: e.target.value,
                              }))
                            }
                            onClick={(e) => {
                              e.stopPropagation()
                              setPreviewIndex(idx)
                            }}
                            className="h-7 text-sm flex-1 min-w-0"
                          />
                          {pack.kind === 'scene-bundle' && (
                            <Badge
                              variant="outline"
                              className="text-[11px] shrink-0"
                            >
                              {t('import.sceneBundleBadge')}
                            </Badge>
                          )}
                          <span className="text-xs text-muted-foreground tabular-nums shrink-0">
                            {pack.rawSceneCount !== finalCount
                              ? `${pack.rawSceneCount} → ${finalCount}`
                              : finalCount}
                          </span>
                        </div>
                      )
                    })}
                  </div>
                </div>
              )}

              {/* Multi-slot variation mode selector (shown only when relevant) */}
              {hasMultiSlot && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <label className="text-xs font-medium text-muted-foreground uppercase tracking-wider">
                      {t('import.multiSlotMode')}
                    </label>
                    <span className="text-xs text-muted-foreground tabular-nums">
                      {t('import.sceneCountDelta', {
                        raw: totals.raw,
                        final: totals.final,
                      })}
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    {modeOptions.map((opt) => {
                      const active = multiSlotMode === opt.value
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() => handleModeChange(opt.value)}
                          className={cn(
                            'rounded-lg border px-3 py-2 text-left transition-colors',
                            active
                              ? 'border-primary/50 bg-primary/10 text-foreground'
                              : 'border-border bg-card hover:bg-muted/40 text-muted-foreground',
                          )}
                        >
                          <div className="text-xs font-medium text-foreground">
                            {opt.label}
                          </div>
                          <div className="text-[11px] text-muted-foreground mt-0.5 leading-snug">
                            {opt.desc}
                          </div>
                        </button>
                      )
                    })}
                  </div>
                </div>
              )}

              {/* Library pieces selector (shown only when non-empty pieces exist) */}
              {libraryMeta.options.length > 0 && (
                <div className="rounded-lg border border-border overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setPiecesExpanded((v) => !v)}
                    className="w-full flex items-center justify-between px-3 py-2 text-left hover:bg-muted/40 transition-colors"
                  >
                    <span className="text-xs font-medium text-muted-foreground">
                      {t('import.libraryPiecesTitle', {
                        enabled: enabledPieceCount,
                        total: libraryMeta.options.length,
                      })}
                    </span>
                    <HugeiconsIcon
                      icon={ArrowDown01Icon}
                      className={cn(
                        'size-4 text-muted-foreground transition-transform',
                        piecesExpanded && 'rotate-180',
                      )}
                    />
                  </button>
                  {piecesExpanded && (
                    <div className="border-t border-border px-3 py-2.5 space-y-2">
                      <p className="text-[11px] text-muted-foreground">
                        {t('import.libraryPiecesHint')}
                      </p>
                      <div className="max-h-36 overflow-y-auto space-y-1.5 pr-1">
                        {libraryMeta.options.map((opt) => {
                          const checked = enabledPieces.has(opt.key)
                          return (
                            <label
                              key={opt.key}
                              className="flex items-start gap-2 text-xs cursor-pointer rounded px-1.5 py-1 hover:bg-muted/40"
                            >
                              <Checkbox
                                checked={checked}
                                onCheckedChange={() => togglePiece(opt.key)}
                                className="mt-0.5"
                              />
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span className="font-medium text-foreground">
                                    {opt.pieceName}
                                  </span>
                                  {opt.isCharacterOrOutfit && (
                                    <Badge
                                      variant="outline"
                                      className="text-[10px] py-0 h-4"
                                    >
                                      {t('import.pieceCharOutfit')}
                                    </Badge>
                                  )}
                                  {opt.source === 'external' && (
                                    <Badge
                                      variant="secondary"
                                      className="text-[10px] py-0 h-4"
                                    >
                                      {t('import.pieceExternal')}
                                    </Badge>
                                  )}
                                </div>
                                <p className="text-[11px] text-muted-foreground font-mono truncate">
                                  {opt.prompt}
                                </p>
                              </div>
                            </label>
                          )
                        })}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Emphasis syntax normalization option */}
              <label className="flex items-start gap-2.5 rounded-lg border border-border bg-card/50 px-3 py-2 cursor-pointer hover:bg-muted/30 transition-colors">
                <Checkbox
                  checked={normalizeEmphasis}
                  onCheckedChange={(v) => handleNormalizeChange(v === true)}
                  className="mt-0.5"
                />
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-medium text-foreground">
                    {t('import.normalizeEmphasis')}
                  </div>
                  <p className="text-[11px] text-muted-foreground mt-0.5 leading-snug">
                    {t('import.normalizeEmphasisDesc')}
                  </p>
                </div>
              </label>

              {/* Summary badges */}
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="secondary">
                  {selectedPacks.length > 1
                    ? t('import.importPacksCount', {
                        packs: selectedPacks.length,
                        count: totals.final,
                      })
                    : t('import.importCount', { count: totals.final })}
                </Badge>
              </div>

              {/* Scene list preview (virtualized for large packs) */}
              {previewPack && previewParsed && (
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-muted-foreground uppercase tracking-wider">
                    {isMultiPack
                      ? t('import.scenesPreviewPack', {
                          name:
                            packNames[previewIndex] || previewPack.defaultName,
                        })
                      : t('import.scenesPreview')}
                  </label>
                  <div
                    ref={previewScrollRef}
                    className="rounded-lg border border-border h-56 overflow-y-auto"
                  >
                    <div
                      style={{
                        height: `${virtualizer.getTotalSize()}px`,
                        position: 'relative',
                        width: '100%',
                      }}
                    >
                      {virtualizer.getVirtualItems().map((vRow) => {
                        const scene = previewScenes[vRow.index]
                        const template = scene.placeholders._template || ''
                        return (
                          <div
                            key={vRow.key}
                            style={{
                              position: 'absolute',
                              top: 0,
                              left: 0,
                              width: '100%',
                              height: `${vRow.size}px`,
                              transform: `translateY(${vRow.start}px)`,
                            }}
                            className="px-3 py-2 border-b border-border/50 flex flex-col justify-center"
                          >
                            <div className="flex items-center gap-2">
                              <span className="text-sm font-medium truncate">
                                {scene.name}
                              </span>
                            </div>
                            {template && (
                              <p className="text-xs text-muted-foreground font-mono mt-0.5 truncate">
                                {template}
                              </p>
                            )}
                          </div>
                        )
                      })}
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        {bundle && bundle.packs.length > 0 && (
          <DialogFooter>
            <Button variant="ghost" onClick={() => handleOpenChange(false)}>
              {t('common.cancel')}
            </Button>
            <Button onClick={handleImport} disabled={!canImport}>
              {importing
                ? t('import.importing')
                : selectedPacks.length > 1
                  ? t('import.importPacksCount', {
                      packs: selectedPacks.length,
                      count: totals.final,
                    })
                  : t('import.importCount', { count: totals.final })}
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  )
}

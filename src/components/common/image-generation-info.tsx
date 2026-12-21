import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import type { NAIMetadata } from '@/lib/nai-metadata'
import { getUcPresetLabel, parseNAIMetadata } from '@/lib/nai-metadata'
import { CharacterPositionsMeta } from '@/components/common/character-positions-meta'
import { Badge } from '@/components/ui/badge'
import { Separator } from '@/components/ui/separator'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { getImageLibraryInfo } from '@/server/functions/library'
import {
  AppliedLorasList,
  parseAppliedLoras,
} from '@/components/loras/applied-loras-list'
import { useStyles } from '@/components/styles/use-styles'
import { useTranslation } from '@/lib/i18n'

/** Linked library parts (character / outfit / coordination / axis values). Renders nothing when empty. */
export function ImageLinkedParts({ imageId }: { imageId: number }) {
  const { t } = useTranslation()
  const { data } = useQuery({
    queryKey: ['image-library-info', imageId],
    queryFn: () => getImageLibraryInfo({ data: { imageId } }),
  })
  if (!data) return null
  const { characters, items, presets, axes, bundles, wildcards, hair } = data
  const outfitItems = items.filter((i) => i.kind !== 'hair')
  if (
    !characters.length &&
    !items.length &&
    !hair.length &&
    !presets.length &&
    !axes.length &&
    !bundles.length &&
    !wildcards.length
  )
    return null

  const chip = (
    key: string,
    label: string,
    tab: 'characters' | 'outfits' | 'hair' | 'presets',
    id: number,
    projectId?: number | null,
  ) => (
    <Badge key={key} variant="secondary" asChild>
      <Link
        to="/characters"
        search={{
          tab,
          id,
          projectId: projectId ?? undefined,
          imageDetail: undefined,
        }}
        data-linked-part={`${tab}:${id}`}
      >
        {label}
      </Link>
    </Badge>
  )
  const group = (label: string, children: Array<ReactNode>) =>
    children.length > 0 && (
      <div className="flex flex-wrap items-center gap-1">
        <span className="text-xs text-muted-foreground mr-1">{label}</span>
        {children}
      </div>
    )

  return (
    <>
      <div className="mb-4 space-y-1.5" data-linked-parts>
        <label className="text-sm text-muted-foreground block">
          {t('imageDetail.linkedParts')}
        </label>
        {group(
          t('imageDetail.partCharacter'),
          characters.map((c) =>
            chip(`c${c.id}`, c.name, 'characters', c.id, c.projectId),
          ),
        )}
        {group(
          t('imageDetail.partOutfit'),
          outfitItems.map((c) =>
            chip(`i${c.id}`, c.name, 'outfits', c.id, c.projectId),
          ),
        )}
        {group(
          t('imageDetail.partHair'),
          hair.map((h, i) => (
            <span
              key={`h${i}`}
              className="inline-flex items-center gap-1"
              data-linked-hair={h.id}
              data-hair-source={h.source}
            >
              {chip(`h${i}`, h.name, 'hair', h.id, h.projectId)}
              <span className="text-xs text-muted-foreground">
                {t(`sceneParts.hairSource.${h.source}`)}
                {hair.length > 1 && ` · ${h.characterName}`}
              </span>
            </span>
          )),
        )}
        {group(
          t('imageDetail.partPreset'),
          presets.map((c) => chip(`p${c.id}`, c.name, 'presets', c.id)),
        )}
        {group(
          t('imageDetail.partBundle'),
          bundles.map((b) => (
            <Badge key={`b${b.id}`} variant="secondary" asChild>
              <Link
                to="/bundles"
                search={{ bundle: b.name, imageDetail: undefined }}
                data-linked-part={`bundles:${b.id}`}
              >
                {b.name}
              </Link>
            </Badge>
          )),
        )}
        {wildcards.length > 0 && (
          <div className="space-y-1" data-linked-wildcards>
            <span className="text-xs text-muted-foreground">
              {t('imageDetail.partWildcard')}
            </span>
            {wildcards.map((w, i) =>
              w.inline ? (
                <InlineChoiceRow
                  key={i}
                  label={t('imageDetail.inlineChoice')}
                  options={w.options ?? []}
                  option={w.option}
                />
              ) : (
                <div
                  key={i}
                  className="flex flex-wrap items-center gap-1.5 text-sm"
                  data-linked-wildcard={w.bundle}
                >
                  <Link
                    to="/bundles"
                    search={{ bundle: w.bundle, imageDetail: undefined }}
                    className="text-primary hover:underline"
                  >
                    {w.bundle}
                  </Link>
                  <span className="text-muted-foreground">→</span>
                  <span className="break-words">{w.option || '—'}</span>
                  <span className="text-xs text-muted-foreground">
                    {w.mode === 'sequential' ? 'seq' : w.mode}
                  </span>
                </div>
              ),
            )}
          </div>
        )}
        {axes.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {axes.map((a, i) => (
              <Badge key={i} variant="outline">
                {a.axisName}: {a.valueName}
              </Badge>
            ))}
          </div>
        )}
      </div>
      <Separator className="mb-4" />
    </>
  )
}

/** Inline `||a|b||` pick: `Choice (a | b | c) → b`; long option lists are truncated (tooltip = all). */
function InlineChoiceRow({
  label,
  options,
  option,
}: {
  label: string
  options: Array<string>
  option: string
}) {
  const all = options.map((o) => o || '—').join(' | ')
  return (
    <div
      className="flex min-w-0 items-center gap-1.5 text-sm"
      data-linked-wildcard-inline
    >
      <span className="shrink-0 text-muted-foreground">{label}</span>
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            className="min-w-0 truncate text-muted-foreground"
            data-inline-options
          >
            ({all})
          </span>
        </TooltipTrigger>
        <TooltipContent className="max-w-80 break-words">{all}</TooltipContent>
      </Tooltip>
      <span className="shrink-0 text-muted-foreground">→</span>
      <span className="max-w-[50%] shrink-0 break-words" data-inline-option>
        {option || '—'}
      </span>
    </div>
  )
}

interface DetailLike {
  seed: number | null
  createdAt: string | null
  /** JSON string (or already parsed object) of the stored generation metadata */
  metadata: unknown
}

function parseStored(m: unknown): any {
  if (!m) return null
  if (typeof m !== 'string') return m
  try {
    return JSON.parse(m)
  } catch {
    return null
  }
}

/** Single collapsible "NAI metadata" section: PNG parsed lazily, stored (DB) metadata as fallback/supplement. Remount per image (key). */
export function ImageGenerationInfo({
  detail,
  imageSrc,
}: {
  detail: DetailLike
  imageSrc: string
}) {
  const { t } = useTranslation()
  const [expanded, setExpanded] = useState(false)
  const [naiMeta, setNaiMeta] = useState<NAIMetadata | null>(null)
  const [loading, setLoading] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const meta = parseStored(detail.metadata)
  const comfy = meta?.engine === 'comfyui'

  async function toggle() {
    const willExpand = !expanded
    setExpanded(willExpand)
    // ComfyUI images: the stored metadata is the source (no NAI PNG chunks)
    if (comfy) {
      setLoaded(true)
      return
    }
    if (willExpand && !loaded && imageSrc) {
      setLoading(true)
      try {
        const resp = await fetch(imageSrc)
        const buffer = await resp.arrayBuffer()
        setNaiMeta(await parseNAIMetadata(buffer))
      } catch {
        /* silently fail */
      } finally {
        setLoading(false)
        setLoaded(true)
      }
    }
  }

  const naiShowsRefs = !!(
    naiMeta &&
    (naiMeta.hasVibeTransfer || naiMeta.hasCharacterReference)
  )

  return (
    <div className="mb-4" data-detail-nai>
      <ImageStyleLine meta={meta} />
      {comfy && <ComfyEngineInfo meta={meta} />}
      <button
        onClick={toggle}
        className="flex items-center justify-between w-full text-sm text-muted-foreground mb-2 hover:text-foreground transition-colors"
      >
        <span>
          {comfy ? t('comfy.detail.info') : t('imageDetail.naiMetadata')}
        </span>
        <span className="text-xs">{expanded ? '▲' : '▼'}</span>
      </button>
      {expanded && (
        <div className="space-y-4 animate-in fade-in-0 slide-in-from-top-1 duration-150">
          {loading && (
            <div className="flex items-center gap-2 py-3">
              <div className="size-4 border-2 border-muted-foreground/30 border-t-primary rounded-full animate-spin" />
              <span className="text-xs text-muted-foreground">
                {t('imageDetail.parsing')}
              </span>
            </div>
          )}
          {naiMeta && <NaiMetadataView metadata={naiMeta} />}
          {loaded && comfy && <ComfyStoredInfo meta={meta} />}
          {loaded && !comfy && !naiMeta && (
            <>
              <p className="text-xs text-muted-foreground">
                {t('imageDetail.noNaiMetadata')}
              </p>
              <StoredFallback detail={detail} />
            </>
          )}
          {loaded && (
            <>
              <div className="text-sm text-muted-foreground">
                {t('imageDetail.created')}:{' '}
                {detail.createdAt
                  ? new Date(detail.createdAt).toLocaleString()
                  : 'N/A'}
              </div>
              <CharacterPositionsMeta meta={meta} />
              {!naiShowsRefs && <StoredReferences meta={meta} />}
            </>
          )}
        </div>
      )}
    </div>
  )
}

/**
 * "Style: name" of the image (`metadata.style` `{id, name}`), linking to the
 * style (plain text once the style is deleted).
 */
function ImageStyleLine({ meta }: { meta: any }) {
  const { t } = useTranslation()
  const { data: styles } = useStyles()
  const s = meta?.style
  if (!s || typeof s !== 'object') return null
  const id = typeof s.id === 'number' ? s.id : null
  const name = typeof s.name === 'string' ? s.name : ''
  if (!name) return null
  // a deleted style → plain text (once the style list has loaded)
  const deleted =
    id !== null && styles !== undefined && !styles.some((x) => x.id === id)
  return (
    <div
      className="mb-3 flex min-w-0 items-center gap-1.5 text-sm"
      data-image-style={id ?? name}
      data-image-style-deleted={deleted || undefined}
    >
      <span className="shrink-0 text-muted-foreground">
        {t('styles.info.label')}:
      </span>
      {id !== null && !deleted ? (
        <Link
          to="/styles"
          search={{ style: id, imageDetail: undefined }}
          className="min-w-0 truncate font-medium hover:text-primary hover:underline"
        >
          {name}
        </Link>
      ) : (
        <span className="min-w-0 truncate font-medium">
          {name}
          {deleted && (
            <span className="ml-1 font-normal text-muted-foreground">
              {t('styleChoice.deleted')}
            </span>
          )}
        </span>
      )}
    </div>
  )
}

/**
 * ComfyUI image (spec §2.7): "ComfyUI · <workflow name at that time>" at the
 * top of the parameter area + the values ComfyUI used for controls not fed
 * by 87 (seeds etc.).
 */
function ComfyEngineInfo({ meta }: { meta: any }) {
  const { t } = useTranslation()
  const name =
    typeof meta?.comfy?.workflowName === 'string' ? meta.comfy.workflowName : ''
  const controls = Object.entries(
    (meta?.comfy?.controlValues ?? {}) as Record<string, unknown>,
  ).filter(([, v]) => typeof v === 'number' || typeof v === 'string')
  const loras = parseAppliedLoras(meta?.loras)
  return (
    <div className="mb-3 space-y-1.5">
      <div
        data-testid="image-engine"
        className="text-sm font-medium"
        title={meta?.comfy?.workflowPath}
      >
        ComfyUI{name ? ` · ${name}` : ''}
      </div>
      {controls.length > 0 && (
        <div data-comfy-control-values>
          <span className="mb-0.5 block text-xs text-muted-foreground">
            {t('comfy.detail.controlValues')}
          </span>
          <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-xs">
            {controls.map(([key, value]) => {
              const dot = key.indexOf('.')
              const id = dot > 0 ? key.slice(0, dot) : key
              const input = dot > 0 ? key.slice(dot + 1) : ''
              return (
                <NaiRow
                  key={key}
                  label={t('comfy.detail.node', { id, input })}
                  value={String(value)}
                />
              )
            })}
          </div>
        </div>
      )}
      <AppliedLorasList loras={loras} />
    </div>
  )
}

/** Prompt block of the stored ComfyUI info */
function PromptBlock({
  label,
  text,
  maxH = 'max-h-28',
}: {
  label: string
  text: string
  maxH?: string
}) {
  return (
    <div>
      <label className="text-xs text-muted-foreground block mb-0.5">
        {label}
      </label>
      <p
        className={`text-xs font-mono text-foreground/80 whitespace-pre-wrap bg-secondary/50 p-1.5 rounded-md overflow-y-auto ${maxH}`}
      >
        {text}
      </p>
    </div>
  )
}

/** ComfyUI image: sent parameters (only the ones that have a value) + 87 prompts */
function ComfyStoredInfo({ meta }: { meta: any }) {
  const { t } = useTranslation()
  const p = meta?.parameters ?? {}
  const rows: Array<[string, string | number]> = []
  if (p.width != null && p.height != null)
    rows.push([t('imageDetail.size'), `${p.width}x${p.height}`])
  if (p.steps != null) rows.push([t('imageDetail.steps'), p.steps])
  if (p.scale != null) rows.push([t('imageDetail.cfg'), p.scale])
  if (p.cfgRescale != null) rows.push(['Rescale', p.cfgRescale])
  if (p.seed != null) rows.push([t('imageDetail.seed'), p.seed])
  if (p.sampler) rows.push([t('imageDetail.sampler'), p.sampler])
  if (p.scheduler) rows.push(['Scheduler', p.scheduler])
  const [sentOpen, setSentOpen] = useState(false)
  const characters = promptCharacters(meta?.prompts?.characterPrompts)
  const rawSent = meta?.comfy?.sentPrompts
  const sent =
    rawSent && typeof rawSent === 'object'
      ? {
          prompt: typeof rawSent.prompt === 'string' ? rawSent.prompt : '',
          negative:
            typeof rawSent.negative === 'string' ? rawSent.negative : '',
          characters: promptCharacters(rawSent.characters),
        }
      : null
  return (
    <div className="space-y-3" data-comfy-stored-info>
      {rows.length > 0 && (
        <div className="grid grid-cols-2 gap-x-3 gap-y-0.5 text-xs">
          {rows.map(([label, value]) => (
            <NaiRow key={label} label={label} value={value} />
          ))}
        </div>
      )}
      {meta?.prompts?.generalPrompt && (
        <div>
          <label className="text-xs text-muted-foreground block mb-0.5">
            {t('imageDetail.generalPrompt')}
          </label>
          <p className="text-xs font-mono text-foreground/80 whitespace-pre-wrap bg-secondary/50 p-1.5 rounded-md max-h-28 overflow-y-auto">
            {meta.prompts.generalPrompt}
          </p>
        </div>
      )}
      {meta?.prompts?.negativePrompt && (
        <div>
          <label className="text-xs text-muted-foreground block mb-0.5">
            {t('imageDetail.negativePrompt')}
          </label>
          <p className="text-xs font-mono text-foreground/80 whitespace-pre-wrap bg-secondary/50 p-1.5 rounded-md max-h-20 overflow-y-auto">
            {meta.prompts.negativePrompt}
          </p>
        </div>
      )}
      {characters.map((c, i) => (
        <PromptBlock
          key={i}
          label={`${t('loras.info.characterPrompts')} · ${c.name || i + 1}`}
          text={[c.prompt, c.negative && `UC: ${c.negative}`]
            .filter(Boolean)
            .join('\n')}
          maxH="max-h-24"
        />
      ))}
      {sent && (
        <div data-comfy-sent-prompts>
          <button
            type="button"
            onClick={() => setSentOpen((o) => !o)}
            aria-expanded={sentOpen}
            className="flex w-full items-center justify-between text-xs text-muted-foreground hover:text-foreground"
          >
            <span>{t('loras.info.sentPrompts')}</span>
            <span>{sentOpen ? '▲' : '▼'}</span>
          </button>
          {sentOpen && (
            <div className="mt-1.5 space-y-2">
              {sent.prompt && (
                <PromptBlock
                  label={t('imageDetail.generalPrompt')}
                  text={sent.prompt}
                />
              )}
              {sent.negative && (
                <PromptBlock
                  label={t('imageDetail.negativePrompt')}
                  text={sent.negative}
                  maxH="max-h-20"
                />
              )}
              {sent.characters.map((c, i) => (
                <PromptBlock
                  key={i}
                  label={`${t('loras.info.characterPrompts')} · ${c.name || i + 1}`}
                  text={[c.prompt, c.negative && `UC: ${c.negative}`]
                    .filter(Boolean)
                    .join('\n')}
                  maxH="max-h-24"
                />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

/** DB-derived seed / parameters / prompts, shown only when the PNG has no NAI metadata */
function StoredFallback({ detail }: { detail: DetailLike }) {
  const { t } = useTranslation()
  const meta = parseStored(detail.metadata)
  return (
    <div className="space-y-3">
      <div className="text-sm text-muted-foreground">
        {t('imageDetail.seed')}: {detail.seed ?? 'N/A'}
      </div>
      {meta?.parameters && (
        <div className="text-sm space-y-0.5 text-muted-foreground">
          {meta.parameters.width && (
            <p>
              {t('imageDetail.size')}: {meta.parameters.width}x
              {meta.parameters.height}
            </p>
          )}
          {meta.parameters.steps && (
            <p>
              {t('imageDetail.steps')}: {meta.parameters.steps}
            </p>
          )}
          {meta.parameters.sampler && (
            <p>
              {t('imageDetail.sampler')}: {meta.parameters.sampler}
            </p>
          )}
        </div>
      )}
      {meta?.prompts?.generalPrompt && (
        <div>
          <label className="text-xs text-muted-foreground block mb-0.5">
            {t('imageDetail.generalPrompt')}
          </label>
          <p className="text-xs font-mono text-foreground/80 whitespace-pre-wrap bg-secondary/50 p-1.5 rounded-md max-h-28 overflow-y-auto">
            {meta.prompts.generalPrompt}
          </p>
        </div>
      )}
      {meta?.prompts?.negativePrompt && (
        <div>
          <label className="text-xs text-muted-foreground block mb-0.5">
            {t('imageDetail.negativePrompt')}
          </label>
          <p className="text-xs font-mono text-foreground/80 whitespace-pre-wrap bg-secondary/50 p-1.5 rounded-md max-h-20 overflow-y-auto">
            {meta.prompts.negativePrompt}
          </p>
        </div>
      )}
    </div>
  )
}

/** Vibe / precise / SnapRef reference strengths from stored metadata (when the PNG view has none) */
function StoredReferences({ meta }: { meta: any }) {
  const { t } = useTranslation()
  if (!meta?.referenceMode || meta.referenceMode === 'none' || !meta.references)
    return null
  const vibes: Array<{ strength: number; informationExtracted: number }> =
    meta.referenceMode === 'vibe' ? (meta.references.vibes ?? []) : []
  const precise: Array<{ strength: number; fidelity: number; mode: string }> =
    meta.referenceMode === 'precise' ? (meta.references.precise ?? []) : []
  const snapRef:
    | {
        backend: 'anima' | 'moss'
        adapter?: string
        mode?: string
        fidelity: number
        strength?: number
        twoCharacters?: boolean
        background?: string
        items: Array<{ mode?: string; strength: number }>
      }
    | undefined =
    meta.referenceMode === 'snapref' ? meta.references.snapref : undefined
  if (!vibes.length && !precise.length && !snapRef?.items?.length) return null
  return (
    <div>
      <label className="text-sm text-muted-foreground mb-1.5 block">
        {t('imageDetail.references')}
      </label>
      <div className="text-sm space-y-1 bg-secondary/50 p-2 rounded-md">
        <p className="text-xs text-muted-foreground mb-1.5">
          {meta.referenceMode === 'vibe'
            ? t('reference.vibeTransfer')
            : meta.referenceMode === 'snapref'
              ? `SnapRef (${snapRef?.backend === 'moss' ? t('comfy.snapRef.labelMoss') : t('comfy.snapRef.labelAnima')})${snapRef?.adapter ? ` · ${snapRef.adapter}` : ''}`
              : t('reference.preciseReference')}
        </p>
        {snapRef && (
          <div className="grid grid-cols-2 gap-x-3 gap-y-0.5 text-xs">
            <span className="text-muted-foreground">
              {t('reference.fidelity')}
            </span>
            <span className="text-foreground/80 font-mono">
              {snapRef.fidelity.toFixed(2)}
            </span>
            {snapRef.backend === 'moss' && snapRef.strength != null && (
              <>
                <span className="text-muted-foreground">
                  {t('reference.strength')}
                </span>
                <span className="text-foreground/80 font-mono">
                  {snapRef.strength.toFixed(2)}
                </span>
              </>
            )}
            {snapRef.backend === 'moss' && snapRef.background && (
              <>
                <span className="text-muted-foreground">
                  {t('comfy.snapRef.background')}
                </span>
                <span className="text-foreground/80 font-mono">
                  {snapRef.background}
                </span>
              </>
            )}
            {snapRef.twoCharacters && (
              <>
                <span className="text-muted-foreground">
                  {t('comfy.snapRef.twoCharacters')}
                </span>
                <span className="text-foreground/80 font-mono">ON</span>
              </>
            )}
            {snapRef.items.map((r, i) => (
              <div key={i} className="contents">
                <span className="text-muted-foreground">
                  Ref {i + 1}{' '}
                  {snapRef.backend === 'moss'
                    ? t('comfy.snapRef.weight')
                    : t('reference.strength')}
                </span>
                <span className="text-foreground/80 font-mono">
                  {r.strength.toFixed(2)}
                  {r.mode ? ` · ${r.mode}` : ''}
                </span>
              </div>
            ))}
          </div>
        )}
        {vibes.map((v, i) => (
          <div key={i} className="grid grid-cols-2 gap-x-3 gap-y-0.5 text-xs">
            <span className="text-muted-foreground">
              Vibe {i + 1} {t('reference.strength')}
            </span>
            <span className="text-foreground/80 font-mono">
              {v.strength.toFixed(2)}
            </span>
            <span className="text-muted-foreground">
              Vibe {i + 1} {t('reference.informationExtracted')}
            </span>
            <span className="text-foreground/80 font-mono">
              {v.informationExtracted.toFixed(2)}
            </span>
          </div>
        ))}
        {precise.map((r, i) => (
          <div key={i} className="grid grid-cols-2 gap-x-3 gap-y-0.5 text-xs">
            <span className="text-muted-foreground">
              Ref {i + 1} {t('reference.strength')}
            </span>
            <span className="text-foreground/80 font-mono">
              {r.strength.toFixed(2)}
            </span>
            <span className="text-muted-foreground">
              Ref {i + 1} {t('reference.fidelity')}
            </span>
            <span className="text-foreground/80 font-mono">
              {r.fidelity.toFixed(2)}
            </span>
            <span className="text-muted-foreground">
              Ref {i + 1} {t('reference.mode')}
            </span>
            <span className="text-foreground/80 font-mono">{r.mode}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

// ─── Compact NAI Metadata viewer ──────────────────────────────────────────

function NaiMetadataView({ metadata }: { metadata: NAIMetadata }) {
  return (
    <div className="space-y-3">
      {metadata.source && (
        <div className="flex items-center gap-1.5">
          <span className="text-xs px-1.5 py-0.5 rounded bg-muted text-muted-foreground">
            {metadata.source === 'text_chunk' ? 'tEXt Chunk' : 'Stealth Alpha'}
          </span>
        </div>
      )}

      {metadata.model && (
        <div>
          <label className="text-xs text-muted-foreground block mb-0.5">
            Model
          </label>
          <p className="text-sm font-mono text-foreground/80">
            {metadata.model}
          </p>
        </div>
      )}

      {metadata.prompt && (
        <div>
          <label className="text-xs text-muted-foreground block mb-0.5">
            Positive
          </label>
          <p className="text-xs font-mono text-foreground/80 whitespace-pre-wrap bg-secondary/50 p-1.5 rounded-md max-h-28 overflow-y-auto">
            {metadata.prompt}
          </p>
        </div>
      )}

      {metadata.negativePrompt && (
        <div>
          <label className="text-xs text-muted-foreground block mb-0.5">
            Negative
          </label>
          <p className="text-xs font-mono text-foreground/80 whitespace-pre-wrap bg-secondary/50 p-1.5 rounded-md max-h-20 overflow-y-auto">
            {metadata.negativePrompt}
          </p>
        </div>
      )}

      {/* V4 Characters */}
      {metadata.v4_prompt?.caption?.char_captions?.map((char, i) => {
        const negChar = metadata.v4_negative_prompt?.caption?.char_captions?.[i]
        return (
          <div key={i} className="space-y-1.5">
            <div>
              <label className="text-xs text-muted-foreground block mb-0.5">
                Character {i + 1}
              </label>
              <p className="text-xs font-mono text-foreground/80 whitespace-pre-wrap bg-secondary/50 p-1.5 rounded-md max-h-20 overflow-y-auto">
                {char.char_caption}
              </p>
            </div>
            {negChar?.char_caption && (
              <div>
                <label className="text-xs text-muted-foreground block mb-0.5">
                  Character {i + 1} Negative
                </label>
                <p className="text-xs font-mono text-foreground/80 whitespace-pre-wrap bg-secondary/50 p-1.5 rounded-md max-h-16 overflow-y-auto">
                  {negChar.char_caption}
                </p>
              </div>
            )}
          </div>
        )
      })}

      {/* Parameters grid */}
      <div>
        <label className="text-xs text-muted-foreground block mb-1">
          Parameters
        </label>
        <div className="grid grid-cols-2 gap-x-3 gap-y-0.5 text-xs">
          {metadata.width != null && metadata.height != null && (
            <NaiRow
              label="Size"
              value={`${metadata.width}x${metadata.height}`}
            />
          )}
          {metadata.steps != null && (
            <NaiRow label="Steps" value={metadata.steps} />
          )}
          {metadata.cfgScale != null && (
            <NaiRow label="CFG" value={metadata.cfgScale} />
          )}
          {metadata.cfgRescale != null && metadata.cfgRescale > 0 && (
            <NaiRow label="Rescale" value={metadata.cfgRescale} />
          )}
          {metadata.seed != null && (
            <NaiRow label="Seed" value={metadata.seed} />
          )}
          {metadata.sampler && (
            <NaiRow label="Sampler" value={metadata.sampler} />
          )}
          {metadata.scheduler && (
            <NaiRow label="Scheduler" value={metadata.scheduler} />
          )}
          {metadata.smea != null && (
            <NaiRow label="SMEA" value={metadata.smea ? 'On' : 'Off'} />
          )}
          {metadata.smeaDyn != null && (
            <NaiRow label="DYN" value={metadata.smeaDyn ? 'On' : 'Off'} />
          )}
          {metadata.variety != null && (
            <NaiRow label="Variety+" value={metadata.variety ? 'On' : 'Off'} />
          )}
          {metadata.qualityToggle != null && (
            <NaiRow
              label="Quality"
              value={metadata.qualityToggle ? 'On' : 'Off'}
            />
          )}
          {metadata.ucPreset != null && (
            <NaiRow label="UC" value={getUcPresetLabel(metadata.ucPreset)} />
          )}
        </div>
      </div>

      {/* Reference info */}
      {(metadata.hasVibeTransfer || metadata.hasCharacterReference) && (
        <div>
          <label className="text-xs text-muted-foreground block mb-1">
            References
          </label>
          <div className="text-xs space-y-0.5 text-foreground/80">
            {metadata.hasVibeTransfer &&
              metadata.vibeTransferInfo?.map((vt, i) => (
                <p key={`vt-${i}`}>
                  Vibe {i + 1}: str {vt.strength.toFixed(2)}, info{' '}
                  {vt.informationExtracted.toFixed(2)}
                </p>
              ))}
            {metadata.hasCharacterReference &&
              metadata.characterReferenceInfo?.map((cr, i) => (
                <p key={`cr-${i}`}>
                  CharRef {i + 1}: str {cr.strength.toFixed(2)}, info{' '}
                  {cr.informationExtracted.toFixed(2)}
                </p>
              ))}
          </div>
        </div>
      )}
    </div>
  )
}

function NaiRow({ label, value }: { label: string; value: string | number }) {
  return (
    <>
      <span className="text-muted-foreground">{label}</span>
      <span className="text-foreground/80 font-mono">{value}</span>
    </>
  )
}

function promptCharacters(
  v: unknown,
): Array<{ name: string; prompt: string; negative: string }> {
  if (!Array.isArray(v)) return []
  return v.flatMap((c) =>
    c && typeof c === 'object'
      ? [
          {
            name: typeof c.name === 'string' ? c.name : '',
            prompt: typeof c.prompt === 'string' ? c.prompt : '',
            negative: typeof c.negative === 'string' ? c.negative : '',
          },
        ]
      : [],
  )
}

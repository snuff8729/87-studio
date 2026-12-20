import { eq, inArray, ne } from 'drizzle-orm'
import { db } from '../db'
import {
  characterSceneOverrides,
  characters,
  libraryCharacters,
  projectScenes,
  projects,
  promptBundles,
  styles,
} from '../db/schema'
import { createLogger } from './logger'
import { loadLibraryData } from './parts'
import { isStyleMigrationDone } from './style-migration-runner'
import type { AxisValues, OutfitEntry } from '@/lib/character-parts'
import type { PositionSpec } from '@/lib/character-positions'
import type { BundleDef, ParsedBundleRef, WildcardEntry } from '@/lib/wildcard'
import type { StyleEngine, StyleSlot } from '@/lib/style-bundles'
import type { LoraEntry } from '@/lib/loras'
import type {
  StyleChoice,
  StyleChoiceSnapshot,
  StyleSnapshot,
} from '@/lib/styles'
import {
  effectiveStyleChoice,
  paramsEngine,
  parseSceneStyle,
  prependStylePrompt,
  previewStylePrompt,
  resolveSnapshotTexts,
  sanitizeStyleChoice,
  snapshotChoice,
  snapshotForEngine,
  snapshotToStyleInfo,
} from '@/lib/styles'
import {
  appendStyleNegative,
  firstStyleIn,
  parseStyleParams,
  sanitizeStyleEngine,
  toStyleInfo,
} from '@/lib/style-bundles'
import { extractPlaceholders, resolvePlaceholders } from '@/lib/placeholder'
import {
  applyParts,
  composeParts,
  effectiveAxisValues,
  parseAxisValues,
  parseOutfitEntries,
  relevantAxes,
  resolveVarValues,
} from '@/lib/character-parts'
import {
  AI_POSITION,
  applyOverride,
  parsePositionSpec,
} from '@/lib/character-positions'
import {
  effectiveMode,
  normalizeKind,
  normalizeMode,
  parseWildcardOptions,
  previewWildcardPrompts,
  replaceBundleRefs,
  wildcardMarker,
} from '@/lib/wildcard'
import { effectivePresence } from '@/lib/scene-characters'
import {
  parseLoraOff,
  parseLoras,
  sanitizeLoras,
  stripStyleMarkers,
  styleMarker,
} from '@/lib/loras'

const log = createLogger('prompt')

export interface ResolvedPrompts {
  generalPrompt: string
  negativePrompt: string
  characterPrompts: Array<{
    characterId: number
    name: string
    prompt: string
    negative: string
    /** Resolved (default + scene override) position; absent = ai */
    position?: PositionSpec
    /**
     * Effective axis values (global + local) used to compose this slot; only
     * for slots that use parts. Recorded for the gallery axis filter.
     */
    axisValues?: AxisValues
    /** Outfit items hidden by occlusion in this scene (parts slots only) */
    hiddenItems?: Array<{ itemId: number; coveredBy: Array<number> }>
    /** Outfit items that yield no text under the scene's axis values (not hidden) */
    emptyItemIds?: Array<number>
    /** Linked library character yields no text under the scene's axis values */
    charEmpty?: boolean
    /** Items with some (not all) fragments hidden (parts slots only) */
    partialItems?: Array<{
      itemId: number
      fragmentIds: Array<number>
      coveredBy: Array<number>
      details: Array<{ fragmentId: number; coveredBy: Array<number> }>
    }>
    /** Effective outfit entries before occlusion (parts slots only) */
    outfitEntries?: Array<OutfitEntry>
    /** Linked library character (parts slots only) */
    libraryCharacterId?: number
    /** Outfit items that contributed at least one fragment (not hidden) */
    outfitItemIds?: Array<number>
    /**
     * Character LoRAs (library character's when linked, else the slot's);
     * absent = none. Replace slots have none.
     */
    loras?: Array<LoraEntry>
  }>
  usedBundleIds?: Array<number>
  /**
   * Wildcard bundle occurrences. The prompt strings hold `@{wc:N}` markers;
   * the generation loop picks one option per image (see `@/lib/wildcard`).
   */
  wildcards?: Array<WildcardEntry>
  /**
   * Style bundles in the general prompt, in text order. The generation loop
   * picks the image's style from these (see `@/lib/style-bundles`).
   */
  styleSlots?: Array<StyleSlot>
  /**
   * Project / scene LoRAs (absent = none). Applied per image by the
   * generation loop (ComfyUI only, see `applyLorasToImage`).
   */
  loras?: {
    project: Array<LoraEntry>
    /** Project LoRA names turned off in this scene */
    projectOff: Array<string>
    scene: Array<LoraEntry>
  }
  /**
   * LoRAs of style bundles expanded with a `@{sl:<bundleId>}` marker
   * (key = bundle id). Only markers left in the final text apply.
   */
  styleLoras?: Record<string, { bundle: string; loras: Array<LoraEntry> }>
  /**
   * The styles one image picks from (Params / scene choice), copied at
   * Generate time. The generation loop picks per image (`resolveStyleForImage`)
   * and puts the style prompt in front of the general prompt. Absent = none
   * (and in old jobs, which use `styleSlots` instead).
   */
  styleChoice?: StyleChoiceSnapshot
}

/** Prompts with wildcard markers shown as `{a | b | c}` (previews, queue view) */
export function previewResolvedPrompts<T extends ResolvedPrompts>(
  prompts: T,
): T {
  const picked = previewWildcardPrompts(prompts)
  // Style LoRA markers are not shown
  const shown: T = {
    ...picked,
    generalPrompt: stripStyleMarkers(picked.generalPrompt),
    negativePrompt: stripStyleMarkers(picked.negativePrompt),
    characterPrompts: picked.characterPrompts.map((c) => ({
      ...c,
      prompt: stripStyleMarkers(c.prompt),
      negative: stripStyleMarkers(c.negative),
    })),
  }
  // Style choice: its prompt in front (`{그림체: a | b}` for several); a
  // single style's negative is appended to the final negative
  const choice = prompts.styleChoice
  if (choice && choice.styles.length > 0) {
    return {
      ...shown,
      generalPrompt: prependStylePrompt(
        shown.generalPrompt,
        previewStylePrompt(choice),
      ),
      negativePrompt:
        choice.pick === 'single'
          ? appendStyleNegative(
              shown.negativePrompt,
              snapshotToStyleInfo(choice.styles[0]),
            )
          : shown.negativePrompt,
    }
  }
  // A static style's negative is appended to the final negative (old jobs)
  const first = prompts.styleSlots?.[0]
  if (first?.kind !== 'static') return shown
  return {
    ...shown,
    negativePrompt: appendStyleNegative(shown.negativePrompt, first.style),
  }
}

/** Styles by id as job snapshots (deleted ids are simply missing). */
export function loadStyleSnapshots(
  ids: Array<number>,
): Map<number, StyleSnapshot> {
  const out = new Map<number, StyleSnapshot>()
  const unique = [...new Set(ids)]
  if (unique.length === 0) return out
  const rows = db.select().from(styles).where(inArray(styles.id, unique)).all()
  for (const r of rows) {
    out.set(r.id, {
      id: r.id,
      name: r.name,
      prompt: r.prompt,
      negative: r.negative,
      params: parseStyleParams(r.params),
      loras: parseLoras(r.loras),
      engine: sanitizeStyleEngine(r.engine),
    })
  }
  return out
}

/**
 * `ResolvedPrompts.styleChoice` for a choice (undefined = no style). Styles
 * made for the other engine are left out (kept in the choice, not applied).
 */
export function snapshotStyleChoice(
  choice: StyleChoice,
  engine: StyleEngine,
): StyleChoiceSnapshot | undefined {
  if (choice.mode === 'none') return undefined
  return snapshotForEngine(
    snapshotChoice(choice, loadStyleSnapshots(choice.ids)),
    engine,
  )
}

/**
 * Load all bundles as name→definition map. Style bundles are no longer bundles
 * (moved to `styles` at startup); any left over are ignored — unless the
 * migration has not completed (then they still work as before).
 */
function loadBundleMap(): Map<string, BundleDef> {
  const rows = db
    .select({
      id: promptBundles.id,
      name: promptBundles.name,
      content: promptBundles.content,
      kind: promptBundles.kind,
      wildcardMode: promptBundles.wildcardMode,
      negative: promptBundles.negative,
      styleParams: promptBundles.styleParams,
      loras: promptBundles.loras,
    })
    .from(promptBundles)
    .where(
      isStyleMigrationDone(db) ? ne(promptBundles.kind, 'style') : undefined,
    )
    .all()
  return new Map(
    rows.map((r) => [
      r.name,
      {
        id: r.id,
        name: r.name,
        content: r.content,
        kind: normalizeKind(r.kind),
        wildcardMode: normalizeMode(r.wildcardMode),
        negative: r.negative,
        styleParams: parseStyleParams(r.styleParams),
        loras: parseLoras(r.loras),
      },
    ]),
  )
}

/**
 * Bundle resolution state for one synthesis: tracks used bundle ids and
 * collects wildcard entries. Text bundles are inlined (single pass, as always);
 * a wildcard becomes a `@{wc:N}` marker whose options are resolved here
 * (text bundles inlined, slots filled, nested wildcards dropped).
 */
class BundleResolver {
  readonly usedIds = new Set<number>()
  readonly wildcards: Array<WildcardEntry> = []
  readonly styleSlots: Array<StyleSlot> = []
  readonly styleLoras: NonNullable<ResolvedPrompts['styleLoras']> = {}

  constructor(private readonly bundleMap: Map<string, BundleDef>) {}

  private lookup = (name: string) => this.bundleMap.get(name)

  private addWildcard(
    ref: ParsedBundleRef,
    placeholders?: Record<string, string>,
    captureStyle = false,
    markStyles = false,
  ): string {
    const { bundle } = ref
    this.usedIds.add(bundle.id)
    const before = new Set(this.usedIds)
    const all = parseWildcardOptions(bundle.content)
    const rawOptions = ref.fixed ? [all[ref.fixed.index]] : all
    const options = rawOptions.map((o) =>
      this.resolve(o, placeholders, false, false, markStyles),
    )
    // The first style bundle in an option line is that option's style
    const optionStyles = rawOptions.map((o) => firstStyleIn(o, this.lookup))
    // Option bundles are not linked to images (only the wildcard bundle is)
    for (const used of [...this.usedIds]) {
      if (!before.has(used)) this.usedIds.delete(used)
    }
    const id = this.wildcards.length
    if (captureStyle && optionStyles.some((s) => s)) {
      this.styleSlots.push({ kind: 'wildcard', wildcardId: id })
    }
    this.wildcards.push({
      id,
      bundleId: bundle.id,
      bundle: bundle.name,
      mode: effectiveMode(ref),
      options,
      ...(ref.fixed && { fixedIndex: ref.fixed.index }),
      ...(optionStyles.some((s) => s) && { optionStyles }),
    })
    return wildcardMarker(id)
  }

  /**
   * Resolve bundles, then (when given) `@{slot:...}` placeholders. Wildcard
   * choice comes first so options can still hold slots. Slot values may hold
   * wildcard refs too (their text-bundle refs stay literal, as before; style
   * refs are inlined). `captureStyle` records style bundles (static and
   * wildcard) in text order — only for the general prompt. `markStyles`
   * (positive prompts) puts a `@{sl:<id>}` marker before the content of a
   * style bundle that has LoRAs and records them in `styleLoras`.
   */
  resolve(
    template: string,
    placeholders?: Record<string, string>,
    allowWildcard = true,
    captureStyle = false,
    markStyles = false,
  ): string {
    const onRef = (ref: ParsedBundleRef) => {
      if (ref.bundle.kind !== 'wildcard') {
        this.usedIds.add(ref.bundle.id)
        if (captureStyle && ref.bundle.kind === 'style') {
          this.styleSlots.push({
            kind: 'static',
            style: toStyleInfo(ref.bundle),
          })
        }
        const loras = ref.bundle.loras ?? []
        if (markStyles && ref.bundle.kind === 'style' && loras.length > 0) {
          this.styleLoras[String(ref.bundle.id)] = {
            bundle: ref.bundle.name,
            loras,
          }
          return styleMarker(ref.bundle.id) + ref.bundle.content
        }
        return ref.bundle.content
      }
      return allowWildcard
        ? this.addWildcard(ref, placeholders, captureStyle, markStyles)
        : ''
    }
    // Slot values holding bundle refs (wildcards / styles) are processed at
    // the slot's position in the text, so style order follows the final prompt
    const values: Record<string, string> = { ...placeholders }
    const processed = new Set<string>()
    const processSlot = (key: string) => {
      const v = values[key]
      if (processed.has(key)) return
      processed.add(key)
      if (!v?.includes('@{bundle:')) return
      values[key] = replaceBundleRefs(
        v,
        this.lookup,
        (ref) => {
          if (ref.bundle.kind === 'wildcard') {
            return this.addWildcard(ref, placeholders, captureStyle, markStyles)
          }
          if (ref.bundle.kind === 'style') return onRef(ref)
          return ref.match ?? ''
        },
        (m) => m,
      )
    }
    const canSlots = !!placeholders && allowWildcard
    const body = template.replace(
      /@\{(bundle|slot):([^}]+)\}/g,
      (match, kind: string, rest: string) => {
        if (kind === 'slot') {
          if (canSlots) processSlot(rest)
          return match
        }
        return replaceBundleRefs(match, this.lookup, onRef)
      },
    )
    if (!placeholders) return body
    if (!allowWildcard) return resolvePlaceholders(body, placeholders)
    // Slots that only appeared through bundle content
    for (const key of extractPlaceholders(body)) processSlot(key)
    return resolvePlaceholders(body, values)
  }

  /**
   * A style's prompt / negative (Params / scene style choice): text bundles
   * inlined, `@{slot:...}` filled with the scene values (text bundles in those
   * values inlined too). Wildcard references resolve to '' — a style is one
   * fixed text; the per-image pick happens between styles, not inside one.
   */
  resolveStyleText(
    text: string,
    placeholders?: Record<string, string>,
  ): string {
    if (!text.includes('@{')) return text
    if (!placeholders) return this.resolve(text, undefined, false)
    const values = Object.fromEntries(
      Object.entries(placeholders).map(([k, v]) => [
        k,
        v.includes('@{bundle:') ? this.resolve(v, undefined, false) : v,
      ]),
    )
    return this.resolve(text, values, false)
  }

  record(): Pick<
    ResolvedPrompts,
    'usedBundleIds' | 'wildcards' | 'styleSlots' | 'styleLoras'
  > {
    return {
      usedBundleIds: [...this.usedIds],
      ...(this.wildcards.length > 0 && { wildcards: this.wildcards }),
      ...(this.styleSlots.length > 0 && { styleSlots: this.styleSlots }),
      ...(Object.keys(this.styleLoras).length > 0 && {
        styleLoras: this.styleLoras,
      }),
    }
  }
}

type Library = ReturnType<typeof loadLibraryData>

/**
 * Compose one character slot's library parts (rule 0): effective axis values,
 * occlusion and the `@{char}` / `@{outfit}` placement. `axisLayers` are merged
 * in order on top of the axis defaults (later wins). A slot without a library
 * link and with an empty default outfit has parts off entirely.
 */
export function composeSlotParts(
  library: Library,
  input: {
    charPrompt: string
    libraryCharacterId: number | null
    defaultOutfit: Array<OutfitEntry>
    /** Replaces the default outfit when set (scene override) */
    outfitOverride?: Array<OutfitEntry> | null
    axisLayers: Array<AxisValues>
  },
) {
  const libChar =
    input.libraryCharacterId != null
      ? (library.characters.find((c) => c.id === input.libraryCharacterId) ??
        null)
      : null
  const partsActive =
    input.libraryCharacterId != null || input.defaultOutfit.length > 0
  const outfitEntries = !partsActive
    ? []
    : (input.outfitOverride ?? input.defaultOutfit)
  const outfit = outfitEntries.flatMap((e) => {
    const item = library.items.find((i) => i.id === e.id)
    return item
      ? [{ ...item, varValues: resolveVarValues(item.variables, e.vars) }]
      : []
  })
  const axes = relevantAxes(
    library.axes,
    libChar?.id ?? null,
    outfit.map((i) => i.id),
  )
  const values = effectiveAxisValues(axes, input.axisLayers)
  const parts = composeParts({
    axes,
    character: libChar,
    items: outfit,
    values,
    areas: library.areas,
  })
  return {
    libChar,
    partsActive,
    outfitEntries,
    values,
    parts,
    composedPrompt: applyParts(input.charPrompt, parts),
  }
}

/** The parts fields recorded on a resolved character prompt. */
export function partsRecord(
  library: Library,
  s: ReturnType<typeof composeSlotParts>,
) {
  const { libChar, parts, outfitEntries, values } = s
  return {
    axisValues: values,
    hiddenItems: parts.hidden,
    partialItems: parts.partial,
    emptyItemIds: parts.emptyItemIds,
    ...(libChar && !parts.char && { charEmpty: true }),
    outfitEntries: outfitEntries.filter((e) =>
      library.items.some((i) => i.id === e.id),
    ),
    ...(libChar && { libraryCharacterId: libChar.id }),
    outfitItemIds: parts.contributingItemIds,
  }
}

export function synthesizePrompts(
  projectId: number,
  projectSceneId: number,
): ResolvedPrompts {
  const project = db
    .select()
    .from(projects)
    .where(eq(projects.id, projectId))
    .get()
  if (!project) throw new Error('Project not found')

  const scene = db
    .select()
    .from(projectScenes)
    .where(eq(projectScenes.id, projectSceneId))
    .get()
  if (!scene) throw new Error('Project scene not found')

  const scenePlaceholders: Record<string, string> = JSON.parse(
    scene.placeholders || '{}',
  )

  // Load bundle map for @{...} resolution
  const resolver = new BundleResolver(loadBundleMap())

  // 1) Resolve @{bundle:...} first, then @{slot:...}
  const generalPrompt = resolver.resolve(
    project.generalPrompt || '',
    scenePlaceholders,
    true,
    true,
    true,
  )

  const negativePrompt = resolver.resolve(
    project.negativePrompt || '',
    scenePlaceholders,
  )

  // Resolve character prompts
  const chars = db
    .select()
    .from(characters)
    .where(eq(characters.projectId, projectId))
    .orderBy(characters.slotIndex)
    .all()

  const charOverridesData = db
    .select()
    .from(characterSceneOverrides)
    .where(eq(characterSceneOverrides.projectSceneId, projectSceneId))
    .all()

  const overrideMap = new Map(
    charOverridesData.map((o) => [
      o.characterId,
      JSON.parse(o.placeholders || '{}') as Record<string, string>,
    ]),
  )
  const overrideRowMap = new Map(
    charOverridesData.map((o) => [o.characterId, o]),
  )

  // Character parts library (global + this project's project-only rows)
  const library = loadLibraryData(projectId)
  const sceneAxisValues = parseAxisValues(scene.axisValues)
  const positionOverrideMap = new Map(
    charOverridesData.map((o) => [
      o.characterId,
      parsePositionSpec(o.position, true),
    ]),
  )

  // Scene cast: characters that are Off in this scene are omitted entirely
  const presenceOf = (char: (typeof chars)[number]) =>
    effectivePresence(char.appearance, overrideRowMap.get(char.id)?.presence)
  const presentChars = chars.filter((c) => presenceOf(c) !== 'off')
  const libraryLoras = loadLibraryLoras(
    presentChars.flatMap((c) =>
      c.libraryCharacterId != null ? [c.libraryCharacterId] : [],
    ),
  )

  const characterPrompts = presentChars.map((char) => {
    const charOverrides = overrideMap.get(char.id) || {}
    // General values as base, non-empty character overrides take priority
    const nonEmptyOverrides = Object.fromEntries(
      Object.entries(charOverrides).filter(([_, v]) => v !== ''),
    )
    const mergedPlaceholders = { ...scenePlaceholders, ...nonEmptyOverrides }
    // Compose library character / outfit fragments into the slot prompt
    const overrideRow = overrideRowMap.get(char.id)
    if (presenceOf(char) === 'replace') {
      // Replace: scene-only prompt instead of char prompt/negative and parts
      return {
        characterId: char.id,
        name: char.name,
        prompt: resolver.resolve(
          overrideRow?.replacePrompt ?? '',
          mergedPlaceholders,
          true,
          false,
          true,
        ),
        negative: resolver.resolve(
          overrideRow?.replaceNegative ?? '',
          mergedPlaceholders,
        ),
        position: applyOverride(
          parsePositionSpec(char.position),
          positionOverrideMap.get(char.id),
        ),
      }
    }
    const slotParts = composeSlotParts(library, {
      charPrompt: char.charPrompt,
      libraryCharacterId: char.libraryCharacterId,
      defaultOutfit: parseOutfitEntries(char.outfitItemIds),
      outfitOverride:
        overrideRow?.outfitItemIds != null
          ? parseOutfitEntries(overrideRow.outfitItemIds)
          : null,
      axisLayers: [
        parseAxisValues(char.axisValues),
        sceneAxisValues,
        parseAxisValues(overrideRow?.axisValues),
      ],
    })
    const { composedPrompt, partsActive } = slotParts
    const charLoras =
      char.libraryCharacterId != null
        ? (libraryLoras.get(char.libraryCharacterId) ?? [])
        : parseLoras(char.loras)

    return {
      characterId: char.id,
      name: char.name,
      prompt: resolver.resolve(
        composedPrompt,
        mergedPlaceholders,
        true,
        false,
        true,
      ),
      negative: resolver.resolve(char.charNegative, mergedPlaceholders),
      position: applyOverride(
        parsePositionSpec(char.position),
        positionOverrideMap.get(char.id),
      ),
      ...(partsActive && partsRecord(library, slotParts)),
      ...(charLoras.length > 0 && { loras: charLoras }),
    }
  })

  log.debug('synthesize', 'Prompts synthesized', {
    projectId,
    sceneId: projectSceneId,
    characterCount: presentChars.length,
    placeholderCount: Object.keys(scenePlaceholders).length,
    bundleCount: resolver.usedIds.size,
  })

  const projectParams = parseParams(project.parameters)
  const projectLoras = loraLayers(
    sanitizeLoras(projectParams.loras),
    parseLoraOff(scene.loraOff),
    parseLoras(scene.loras),
  )
  // Style: scene value ?? project value, copied into the job with its
  // prompt / negative resolved (bundles, this scene's slot values)
  const rawStyleChoice = snapshotStyleChoice(
    effectiveStyleChoice(
      parseSceneStyle(scene.style),
      sanitizeStyleChoice(projectParams.style),
    ),
    paramsEngine(projectParams),
  )
  const styleChoice =
    rawStyleChoice &&
    resolveSnapshotTexts(rawStyleChoice, (text) =>
      resolver.resolveStyleText(text, scenePlaceholders),
    )

  return {
    generalPrompt,
    negativePrompt,
    characterPrompts,
    ...resolver.record(),
    ...(projectLoras && { loras: projectLoras }),
    ...(styleChoice && { styleChoice }),
  }
}

function parseParams(json: string | null | undefined): Record<string, unknown> {
  try {
    const v = JSON.parse(json || '{}') as unknown
    return v && typeof v === 'object' && !Array.isArray(v)
      ? (v as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

/** `ResolvedPrompts.loras`, or undefined when there is nothing to apply. */
function loraLayers(
  project: Array<LoraEntry>,
  projectOff: Array<string>,
  scene: Array<LoraEntry>,
): ResolvedPrompts['loras'] {
  if (project.length === 0 && scene.length === 0) return undefined
  return { project, projectOff, scene }
}

/** Library character id → its LoRAs. */
function loadLibraryLoras(ids: Array<number>): Map<number, Array<LoraEntry>> {
  const out = new Map<number, Array<LoraEntry>>()
  const unique = [...new Set(ids)]
  if (unique.length === 0) return out
  const rows = db
    .select({ id: libraryCharacters.id, loras: libraryCharacters.loras })
    .from(libraryCharacters)
    .where(inArray(libraryCharacters.id, unique))
    .all()
  for (const r of rows) out.set(r.id, parseLoras(r.loras))
  return out
}

/** Resolve bundles in raw prompts (for Quick Generate) */
export function resolveBundlesInRawPrompts(
  prompts: ResolvedPrompts,
  /** Style choice copy whose prompt / negative get resolved too (Quick) */
  styleChoice?: StyleChoiceSnapshot,
): ResolvedPrompts {
  const resolver = new BundleResolver(loadBundleMap())

  const generalPrompt = resolver.resolve(
    prompts.generalPrompt,
    undefined,
    true,
    true,
    true,
  )
  const negativePrompt = resolver.resolve(prompts.negativePrompt)
  const characterPrompts = prompts.characterPrompts.map((c) => ({
    ...c,
    prompt: resolver.resolve(c.prompt, undefined, true, false, true),
    negative: resolver.resolve(c.negative),
  }))
  const resolvedStyle =
    styleChoice &&
    resolveSnapshotTexts(styleChoice, (text) => resolver.resolveStyleText(text))

  return {
    generalPrompt,
    negativePrompt,
    characterPrompts,
    ...resolver.record(),
    ...(prompts.loras && { loras: prompts.loras }),
    ...(resolvedStyle && { styleChoice: resolvedStyle }),
  }
}

export interface QuickPromptInput {
  generalPrompt: string
  negativePrompt: string
  characters: Array<{
    name: string
    prompt: string
    negative: string
    position?: PositionSpec
    /** Linked library character (live link; a deleted one is ignored) */
    libraryCharacterId?: number | null
    /** Default outfit entries */
    outfit?: Array<OutfitEntry>
    /** Local (character/item) axis values */
    axisValues?: AxisValues
    /** Character LoRAs (used when not linked to a library character) */
    loras?: Array<LoraEntry>
  }>
  /** Global axis values applied to every character */
  globalAxisValues?: AxisValues
  /** Quick Generate project LoRAs (Params `parameters.loras`) */
  loras?: Array<LoraEntry>
  /** Quick Generate style choice (Params `parameters.style`) */
  style?: StyleChoice
  /** Quick Generate engine (Params `parameters.engine`; styles of the other engine are skipped) */
  engine?: StyleEngine
}

/**
 * Quick Generate: compose library parts (global library only, no project) into
 * the character prompts, then resolve bundles. Slots are numbered -1, -2, ...
 */
export function composeQuickPrompts(input: QuickPromptInput): ResolvedPrompts {
  const library = loadLibraryData(null)
  const libraryLoras = loadLibraryLoras(
    input.characters.flatMap((c) =>
      c.libraryCharacterId != null ? [c.libraryCharacterId] : [],
    ),
  )
  const characterPrompts = input.characters.map((c, i) => {
    const slotParts = composeSlotParts(library, {
      charPrompt: c.prompt,
      libraryCharacterId: c.libraryCharacterId ?? null,
      defaultOutfit: c.outfit ?? [],
      axisLayers: [c.axisValues ?? {}, input.globalAxisValues ?? {}],
    })
    // Linked (and still existing) library character → its LoRAs
    const charLoras = slotParts.libChar
      ? (libraryLoras.get(slotParts.libChar.id) ?? [])
      : sanitizeLoras(c.loras)
    return {
      characterId: -(i + 1),
      name: c.name,
      prompt: slotParts.composedPrompt,
      negative: c.negative,
      position: c.position ?? AI_POSITION,
      ...(slotParts.partsActive && partsRecord(library, slotParts)),
      ...(charLoras.length > 0 && { loras: charLoras }),
    }
  })
  return resolveBundlesInRawPrompts(
    {
      generalPrompt: input.generalPrompt,
      negativePrompt: input.negativePrompt,
      characterPrompts,
      loras: loraLayers(sanitizeLoras(input.loras), [], []),
    },
    snapshotStyleChoice(
      sanitizeStyleChoice(input.style),
      sanitizeStyleEngine(input.engine),
    ),
  )
}

// SD Studio JSON / ZIP import parser
// Transforms SD Studio preset files (project, scene-bundle, standalone library, ZIP)
// into 87-Studio scene pack format.

import { unzipSync } from 'fflate'
import { normalizePromptEmphasis } from './prompt-emphasis'

export interface SdStudioFile {
  name?: string
  kind?: string
  version?: number
  sourceProjectName?: string
  exportedAt?: string
  scenes?: Record<string, SdScene> | Array<SdScene>
  library?: Record<string, SdLibrary>
  pieces?: Array<SdPiece>
}

export interface SdScene {
  name: string
  slots: Array<Array<SdAlternative>>
  mains?: Array<unknown>
  [key: string]: unknown
}

export interface SdAlternative {
  prompt: string
  enabled?: boolean
  id?: string
  characterPrompts?: Array<unknown>
}

export interface SdLibrary {
  name: string
  version?: number
  pieces: Array<SdPiece>
}

export interface SdPiece {
  name: string
  prompt: string
  multi?: boolean
}

// ─── Options & Output types ──────────────────────────────────────────────────

export type MultiSlotMode = 'expand' | 'wildcard' | 'first'

export interface SdStudioParseOptions {
  /** Fallback pack name when root `name` and `sourceProjectName` are absent */
  fallbackName?: string
  /** How to handle slot groups with multiple enabled alternatives (default: 'expand') */
  multiSlotMode?: MultiSlotMode
  /** Extra libraries merged in (e.g. from companion standalone piece JSON files) */
  extraLibraries?: Record<string, SdLibrary>
  /**
   * Optional allow-list of `libKey.pieceName` keys whose prompt values should be
   * substituted. When omitted, all available pieces (embedded + extraLibraries) are used.
   */
  enabledLibraryPieces?: ReadonlySet<string>
  /**
   * Unify varied emphasis syntaxes (`{tag}`, `[tag]`, `(tag:1.2)`, `2.0::tag::`,
   * unbalanced/malformed markers) into canonical `N::tag::` syntax (default: `true`).
   */
  normalizeEmphasis?: boolean
}

export interface ParsedScenePack {
  name: string
  scenes: Array<ParsedScene>
  libraryPieces: Array<string>
}

export interface ParsedScene {
  name: string
  placeholders: Record<string, string>
  sortOrder: number
}

export type SdStudioJsonKind = 'project' | 'scene-bundle' | 'library'

export interface InspectedSdStudioPack {
  kind: 'project' | 'scene-bundle'
  sourcePath: string
  defaultName: string
  raw: SdStudioFile
  /** Raw scene count before any multi-slot expansion */
  rawSceneCount: number
  /** Scene count when expanded via Cartesian product */
  expandedSceneCount: number
  /** True if at least one scene has multiple enabled alternatives */
  hasMultiSlot: boolean
  /** Unique `libKey.pieceName` references found across enabled slots */
  referencedPieces: Array<string>
  /** Libraries embedded inside this file */
  embeddedLibraries: Record<string, SdLibrary>
}

export interface InspectedSdStudioLibrary {
  kind: 'library'
  sourcePath: string
  library: SdLibrary
}

export interface SdStudioInputError {
  sourcePath: string
  message: string
}

export interface SdStudioInputBundle {
  packs: Array<InspectedSdStudioPack>
  libraries: Array<InspectedSdStudioLibrary>
  errors: Array<SdStudioInputError>
}

export interface ResolvedLibraryPieceOption {
  /** Full reference key: `libKey.pieceName` */
  key: string
  libName: string
  pieceName: string
  prompt: string
  source: 'embedded' | 'external'
  /** True when the piece looks like character/outfit data managed separately in 87-Studio */
  isCharacterOrOutfit: boolean
  /** True when this piece is actively referenced by at least one selected pack */
  referenced: boolean
}

// ─── Constants & Helpers ─────────────────────────────────────────────────────

// <library_name.piece_name> refs in prompts
const LIB_REF_RE = /<([^.>]+)\.([^>]+)>/g

// Piece names that represent character appearance, outfits, or camera framing
// managed separately by 87-Studio's character/outfit system.
const CHARACTER_OUTFIT_PIECE_RE =
  /^(?:eyes?|clothed|nsfw\s*clothed|outfit|clothes|hair|구도|nsfw\s*구도|복장|의상|눈)$/i

export function isCharacterOrOutfitPiece(pieceName: string): boolean {
  return CHARACTER_OUTFIT_PIECE_RE.test(pieceName.trim())
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function basenameWithoutExt(filePath: string): string {
  const base = filePath.split(/[/\\]/).pop() ?? filePath
  return base.replace(/\.json$/i, '').trim()
}

function resolvePackName(file: SdStudioFile, fallbackName?: string): string {
  const rootName = typeof file.name === 'string' ? file.name.trim() : ''
  if (rootName) return rootName

  const sourceName =
    typeof file.sourceProjectName === 'string'
      ? file.sourceProjectName.trim()
      : ''
  if (sourceName) {
    const tail = sourceName.split('/').pop()?.trim()
    if (tail) return tail
    return sourceName
  }

  return fallbackName?.trim() || ''
}

function isSceneBundle(file: SdStudioFile): boolean {
  return file.kind === 'sdstudio-scene-bundle' || Array.isArray(file.scenes)
}

function isStandaloneLibrary(file: SdStudioFile): boolean {
  return (
    file.scenes === undefined &&
    typeof file.name === 'string' &&
    file.name.trim().length > 0 &&
    Array.isArray(file.pieces)
  )
}

function extractSceneEntries(file: SdStudioFile): Array<[string, SdScene]> {
  if (Array.isArray(file.scenes)) {
    return file.scenes
      .filter((s): s is SdScene => isPlainObject(s))
      .map((scene, idx) => [String(idx), scene])
  }
  if (isPlainObject(file.scenes)) {
    return Object.entries(file.scenes).filter(
      (entry): entry is [string, SdScene] => isPlainObject(entry[1]),
    )
  }
  return []
}

function buildPieceValues(
  embedded?: Record<string, SdLibrary>,
  extra?: Record<string, SdLibrary>,
  enabledPieces?: ReadonlySet<string>,
): Map<string, string> {
  const pieceValues = new Map<string, string>()

  const mergeLib = (
    libs: Record<string, SdLibrary> | undefined,
    overwriteNonEmptyOnly: boolean,
  ) => {
    if (!libs || !isPlainObject(libs)) return
    for (const [libKey, lib] of Object.entries(libs)) {
      if (!isPlainObject(lib) || !Array.isArray(lib.pieces)) continue
      const names = new Set<string>([libKey])
      if (typeof lib.name === 'string' && lib.name.trim()) {
        names.add(lib.name.trim())
      }
      for (const piece of lib.pieces) {
        if (!isPlainObject(piece) || typeof piece.name !== 'string') continue
        const prompt = typeof piece.prompt === 'string' ? piece.prompt : ''
        for (const ns of names) {
          const fullKey = `${ns}.${piece.name}`
          if (enabledPieces && !enabledPieces.has(fullKey)) {
            if (!pieceValues.has(fullKey)) pieceValues.set(fullKey, '')
            continue
          }
          if (overwriteNonEmptyOnly) {
            const existing = pieceValues.get(fullKey) ?? ''
            if (!existing.trim() && prompt.trim()) {
              pieceValues.set(fullKey, prompt)
            } else if (!pieceValues.has(fullKey)) {
              pieceValues.set(fullKey, prompt)
            }
          } else {
            pieceValues.set(fullKey, prompt)
          }
        }
      }
    }
  }

  mergeLib(embedded, false)
  mergeLib(extra, true)
  return pieceValues
}

function countSceneExpansion(scene: SdScene): number {
  const slots = Array.isArray(scene.slots) ? scene.slots : []
  if (slots.length === 0) return 1
  let total = 1
  let hasAny = false
  for (const group of slots) {
    if (!Array.isArray(group)) continue
    const enabled = group.filter(
      (alt) => isPlainObject(alt) && alt.enabled !== false,
    )
    if (enabled.length > 0) {
      hasAny = true
      total *= enabled.length
    }
  }
  return hasAny ? total : 1
}

function collectReferencedPieces(
  entries: Array<[string, SdScene]>,
): Array<string> {
  const refs = new Set<string>()
  for (const [, scene] of entries) {
    const slots = Array.isArray(scene.slots) ? scene.slots : []
    for (const group of slots) {
      if (!Array.isArray(group)) continue
      for (const alt of group) {
        if (!isPlainObject(alt) || alt.enabled === false) continue
        if (typeof alt.prompt !== 'string') continue
        for (const match of alt.prompt.matchAll(LIB_REF_RE)) {
          refs.add(`${match[1]}.${match[2]}`)
        }
      }
    }
  }
  return [...refs]
}

// ─── Public Inspection & Archive Reading ─────────────────────────────────────

/**
 * Inspects a single parsed JSON value and classifies it as an SD Studio
 * project, scene bundle, or standalone library file.
 */
export function inspectSdStudioJson(
  raw: unknown,
  sourcePath: string,
): InspectedSdStudioPack | InspectedSdStudioLibrary {
  if (!isPlainObject(raw)) {
    throw new Error('Invalid SD Studio file: expected JSON object')
  }

  const file = raw as unknown as SdStudioFile

  if (isStandaloneLibrary(file)) {
    return {
      kind: 'library',
      sourcePath,
      library: {
        name: file.name!.trim(),
        version: file.version,
        pieces: (file.pieces ?? []).filter(
          (p): p is SdPiece => isPlainObject(p) && typeof p.name === 'string',
        ),
      },
    }
  }

  const bundle = isSceneBundle(file)
  const hasScenes = Array.isArray(file.scenes) || isPlainObject(file.scenes)
  const fallback = basenameWithoutExt(sourcePath)
  const defaultName = resolvePackName(file, bundle ? fallback : undefined)

  if (!hasScenes || (!bundle && !defaultName)) {
    throw new Error('Invalid SD Studio file: missing name or scenes')
  }

  const entries = extractSceneEntries(file)
  let expandedSceneCount = 0
  let hasMultiSlot = false
  for (const [, scene] of entries) {
    const combos = countSceneExpansion(scene)
    expandedSceneCount += combos
    if (combos > 1) hasMultiSlot = true
  }

  return {
    kind: bundle ? 'scene-bundle' : 'project',
    sourcePath,
    defaultName: defaultName || fallback || 'Imported Pack',
    raw: file,
    rawSceneCount: entries.length,
    expandedSceneCount,
    hasMultiSlot,
    referencedPieces: collectReferencedPieces(entries),
    embeddedLibraries: isPlainObject(file.library) ? file.library : {},
  }
}

/**
 * Decodes ZIP entry names returned by `fflate`.
 * When a ZIP created on Korean Windows omits the UTF-8 general-purpose flag,
 * `fflate` decodes raw CP949/EUC-KR bytes as Latin-1 (`0x80..0xFF`).
 */
export function decodeZipEntryName(rawName: string): string {
  let hasHighLatin1 = false
  for (let i = 0; i < rawName.length; i++) {
    const code = rawName.charCodeAt(i)
    if (code > 0xff) {
      // Already decoded as Unicode (e.g. UTF-8 Hangul)
      return rawName
    }
    if (code >= 0x80) hasHighLatin1 = true
  }
  if (!hasHighLatin1) return rawName

  const bytes = new Uint8Array(rawName.length)
  for (let i = 0; i < rawName.length; i++) {
    bytes[i] = rawName.charCodeAt(i)
  }

  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    try {
      return new TextDecoder('euc-kr').decode(bytes)
    } catch {
      return rawName
    }
  }
}

const utf8Decoder = new TextDecoder('utf-8')

/**
 * Reads one or more uploaded `.json` / `.zip` files and partitions every JSON
 * entry into scene packs, standalone library files, and per-entry errors.
 */
export function readSdStudioFiles(
  files: ReadonlyArray<{ name: string; bytes: Uint8Array }>,
): SdStudioInputBundle {
  const packs: Array<InspectedSdStudioPack> = []
  const libraries: Array<InspectedSdStudioLibrary> = []
  const errors: Array<SdStudioInputError> = []

  const processJsonBytes = (sourcePath: string, bytes: Uint8Array) => {
    try {
      const text = utf8Decoder.decode(bytes)
      const parsed: unknown = JSON.parse(text)
      const inspected = inspectSdStudioJson(parsed, sourcePath)
      if (inspected.kind === 'library') {
        libraries.push(inspected)
      } else {
        packs.push(inspected)
      }
    } catch (err) {
      errors.push({
        sourcePath,
        message: err instanceof Error ? err.message : 'Invalid JSON file',
      })
    }
  }

  for (const file of files) {
    if (file.name.toLowerCase().endsWith('.zip')) {
      try {
        const entries = unzipSync(file.bytes)
        const jsonEntries: Array<{ path: string; bytes: Uint8Array }> = []
        for (const [rawEntryName, entryBytes] of Object.entries(entries)) {
          const decodedName = decodeZipEntryName(rawEntryName)
          // Skip directories, macOS metadata, and non-JSON files
          if (
            decodedName.endsWith('/') ||
            decodedName.startsWith('__MACOSX/') ||
            decodedName.split('/').pop()?.startsWith('._') ||
            !decodedName.toLowerCase().endsWith('.json')
          ) {
            continue
          }
          jsonEntries.push({ path: decodedName, bytes: entryBytes })
        }

        if (jsonEntries.length === 0) {
          errors.push({
            sourcePath: file.name,
            message: 'No JSON files found in ZIP archive',
          })
          continue
        }

        jsonEntries.sort((a, b) => a.path.localeCompare(b.path))
        for (const entry of jsonEntries) {
          processJsonBytes(entry.path, entry.bytes)
        }
      } catch (err) {
        errors.push({
          sourcePath: file.name,
          message:
            err instanceof Error ? err.message : 'Failed to extract ZIP file',
        })
      }
    } else {
      processJsonBytes(file.name, file.bytes)
    }
  }

  return { packs, libraries, errors }
}

/**
 * Collects selectable non-empty library pieces across the selected packs and
 * any companion standalone library files, along with sensible defaults
 * (embedded non-empty pieces ON; external non-character pieces ON; external
 * character/outfit pieces OFF so they don't clash with 87-Studio outfits).
 */
export function buildLibraryPieceOptions(
  packs: ReadonlyArray<InspectedSdStudioPack>,
  standaloneLibraries: ReadonlyArray<InspectedSdStudioLibrary>,
): {
  options: Array<ResolvedLibraryPieceOption>
  defaultEnabled: Set<string>
  extraLibrariesMap: Record<string, SdLibrary>
} {
  const referencedSet = new Set<string>()
  const byKey = new Map<string, ResolvedLibraryPieceOption>()

  for (const pack of packs) {
    for (const ref of pack.referencedPieces) referencedSet.add(ref)
    for (const [libKey, lib] of Object.entries(pack.embeddedLibraries)) {
      if (!isPlainObject(lib) || !Array.isArray(lib.pieces)) continue
      for (const piece of lib.pieces) {
        if (!isPlainObject(piece) || typeof piece.name !== 'string') continue
        const prompt =
          typeof piece.prompt === 'string' ? piece.prompt.trim() : ''
        if (!prompt) continue
        const key = `${libKey}.${piece.name}`
        if (!byKey.has(key)) {
          byKey.set(key, {
            key,
            libName: libKey,
            pieceName: piece.name,
            prompt,
            source: 'embedded',
            isCharacterOrOutfit: isCharacterOrOutfitPiece(piece.name),
            referenced: false,
          })
        }
      }
    }
  }

  // Merge standalone libraries into a Record keyed by library name
  const extraLibrariesMap: Record<string, SdLibrary> = {}
  for (const item of standaloneLibraries) {
    const libName = item.library.name
    const existing = extraLibrariesMap[libName]
    if (!existing) {
      extraLibrariesMap[libName] = {
        name: libName,
        version: item.library.version,
        pieces: [...item.library.pieces],
      }
    } else {
      // Prefer non-empty prompts when multiple standalone files share the same library name
      const existingByName = new Map(existing.pieces.map((p) => [p.name, p]))
      for (const piece of item.library.pieces) {
        const prev = existingByName.get(piece.name)
        if (!prev || (!prev.prompt?.trim() && piece.prompt?.trim())) {
          existingByName.set(piece.name, piece)
        }
      }
      existing.pieces = [...existingByName.values()]
    }

    for (const piece of item.library.pieces) {
      const prompt = typeof piece.prompt === 'string' ? piece.prompt.trim() : ''
      if (!prompt) continue
      const key = `${libName}.${piece.name}`
      if (!byKey.has(key)) {
        byKey.set(key, {
          key,
          libName,
          pieceName: piece.name,
          prompt,
          source: 'external',
          isCharacterOrOutfit: isCharacterOrOutfitPiece(piece.name),
          referenced: false,
        })
      }
    }
  }

  const options: Array<ResolvedLibraryPieceOption> = []
  const defaultEnabled = new Set<string>()

  for (const opt of byKey.values()) {
    opt.referenced = referencedSet.has(opt.key)
    options.push(opt)
    // Character/outfit pieces default OFF so they don't clash with 87-Studio's
    // separate character & outfit parts; action/pose pieces default ON.
    if (!opt.isCharacterOrOutfit) {
      defaultEnabled.add(opt.key)
    }
  }

  // Sort: referenced first, then non-character before character/outfit, then alphabetical
  options.sort((a, b) => {
    if (a.referenced !== b.referenced) return a.referenced ? -1 : 1
    if (a.isCharacterOrOutfit !== b.isCharacterOrOutfit) {
      return a.isCharacterOrOutfit ? 1 : -1
    }
    return a.key.localeCompare(b.key)
  })

  return { options, defaultEnabled, extraLibrariesMap }
}

// ─── Core Parsing ────────────────────────────────────────────────────────────

export function parseSdStudioFile(
  raw: unknown,
  options: SdStudioParseOptions = {},
): ParsedScenePack {
  if (!isPlainObject(raw)) {
    throw new Error('Invalid SD Studio file: missing name or scenes')
  }

  const file = raw as unknown as SdStudioFile
  const bundle = isSceneBundle(file)
  const hasScenes = Array.isArray(file.scenes) || isPlainObject(file.scenes)
  const packName = resolvePackName(file, options.fallbackName)

  if (!hasScenes || (!bundle && !packName)) {
    throw new Error('Invalid SD Studio file: missing name or scenes')
  }

  const multiSlotMode: MultiSlotMode = options.multiSlotMode ?? 'expand'
  const normalizeEmphasis = options.normalizeEmphasis ?? true
  const pieceValues = buildPieceValues(
    file.library,
    options.extraLibraries,
    options.enabledLibraryPieces,
  )

  // Parse each scene
  const allScenes: Array<ParsedScene> = []
  const takenNames = new Set<string>()
  const nameCount = new Map<string, number>()
  let sortOrder = 0

  for (const [key, scene] of extractSceneEntries(file)) {
    const rawName = typeof scene.name === 'string' ? scene.name.trim() : ''
    const sceneName = rawName || key.trim() || key
    const expanded = expandScene(
      sceneName,
      scene,
      pieceValues,
      multiSlotMode,
      normalizeEmphasis,
    )

    for (const s of expanded) {
      // Deduplicate names while guaranteeing uniqueness against the DB unique index
      const baseKey = s.name.replace(/ \(\d+\)$/, '')
      let candidate = s.name
      const count = nameCount.get(candidate) ?? 0
      if (count > 0 || takenNames.has(candidate)) {
        let suffix = Math.max(count + 1, 2)
        candidate = `${s.name} (${suffix})`
        while (takenNames.has(candidate)) {
          suffix++
          candidate = `${s.name} (${suffix})`
        }
      }
      s.name = candidate
      takenNames.add(candidate)
      nameCount.set(baseKey, (nameCount.get(baseKey) ?? 0) + 1)

      s.sortOrder = sortOrder++
      allScenes.push(s)
    }
  }

  return {
    name: packName || 'Imported Pack',
    scenes: allScenes,
    libraryPieces: [
      ...new Set([...pieceValues.keys()].map((k) => k.split('.').pop()!)),
    ],
  }
}

function resolveAltPrompt(
  prompt: string,
  pieceValues: Map<string, string>,
  normalizeEmphasis: boolean,
): string {
  const replaced = prompt
    .trim()
    .replace(LIB_REF_RE, (_, libName, pieceName) => {
      return pieceValues.get(`${libName}.${pieceName}`) ?? ''
    })
  const normalized = normalizeEmphasis
    ? normalizePromptEmphasis(replaced)
    : replaced
  return cleanPrompt(normalized)
}

function expandScene(
  baseName: string,
  scene: SdScene,
  pieceValues: Map<string, string>,
  multiSlotMode: MultiSlotMode,
  normalizeEmphasis: boolean,
): Array<ParsedScene> {
  const slots = Array.isArray(scene.slots) ? scene.slots : []
  if (slots.length === 0) {
    return [{ name: baseName, placeholders: {}, sortOrder: 0 }]
  }

  // Filter each group to enabled alternatives only
  const enabledGroups: Array<Array<SdAlternative>> = []
  for (const group of slots) {
    if (!Array.isArray(group)) continue
    const enabled = group.filter(
      (alt) => isPlainObject(alt) && alt.enabled !== false,
    )
    if (enabled.length > 0) {
      enabledGroups.push(enabled)
    }
  }

  if (enabledGroups.length === 0) {
    return [{ name: baseName, placeholders: {}, sortOrder: 0 }]
  }

  if (multiSlotMode === 'first') {
    const parts = enabledGroups
      .map((group) =>
        resolveAltPrompt(group[0].prompt ?? '', pieceValues, normalizeEmphasis),
      )
      .filter(Boolean)
    const combined = cleanPrompt(parts.join(', '))
    return [
      {
        name: baseName,
        placeholders: { _template: combined },
        sortOrder: 0,
      },
    ]
  }

  if (multiSlotMode === 'wildcard') {
    const groupParts: Array<string> = []
    for (const group of enabledGroups) {
      const resolved = [
        ...new Set(
          group
            .map((alt) =>
              resolveAltPrompt(alt.prompt ?? '', pieceValues, normalizeEmphasis),
            )
            .filter(Boolean),
        ),
      ]
      if (resolved.length === 0) continue
      if (resolved.length === 1) {
        groupParts.push(resolved[0])
      } else {
        groupParts.push(`||${resolved.join('|')}||`)
      }
    }
    const combined = cleanPrompt(groupParts.join(', '))
    return [
      {
        name: baseName,
        placeholders: { _template: combined },
        sortOrder: 0,
      },
    ]
  }

  // Default: 'expand' — Compute Cartesian product
  const combinations = cartesianProduct(enabledGroups)

  const results: Array<ParsedScene> = []
  const needsIndex = combinations.length > 1

  for (let i = 0; i < combinations.length; i++) {
    const combo = combinations[i]

    // Resolve each slot alternative (library refs + optional emphasis normalization)
    const parts = combo
      .map((alt) =>
        resolveAltPrompt(alt.prompt ?? '', pieceValues, normalizeEmphasis),
      )
      .filter(Boolean)
    const combined = cleanPrompt(parts.join(', '))

    const placeholders: Record<string, string> = { _template: combined }

    const name = needsIndex ? `${baseName}.${i + 1}` : baseName
    results.push({ name, placeholders, sortOrder: 0 })
  }

  return results
}

function cartesianProduct<T>(arrays: Array<Array<T>>): Array<Array<T>> {
  if (arrays.length === 0) return [[]]
  return arrays.reduce<Array<Array<T>>>(
    (acc, group) =>
      acc.flatMap((combo) => group.map((item) => [...combo, item])),
    [[]],
  )
}

function cleanPrompt(text: string): string {
  // Replace multiple commas (with optional whitespace between) with single comma
  let result = text.replace(/,(\s*,)+/g, ',')
  // Remove leading/trailing commas and whitespace
  result = result.replace(/^\s*,\s*/, '').replace(/\s*,\s*$/, '')
  // Normalize whitespace around commas
  result = result.replace(/\s*,\s*/g, ', ')
  return result.trim()
}

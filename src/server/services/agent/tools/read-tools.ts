/**
 * Phase 1 read tools (spec §5.2). Results: compact JSON for the LLM, `kv` /
 * `table` / `images` / `screen` for the timeline. Parts conditions are shown
 * with axis/value NAMES, never ids alone.
 */
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm'
import { db } from '../../../db'
import {
  characterSceneOverrides,
  characters,
  generatedImages,
  libraryCharacters,
  outfitItems,
  projectScenePacks,
  projectScenes,
  projects,
  promptBundles,
  styles,
} from '../../../db/schema'
import { loadLibraryData } from '../../parts'
import { listLoraItems } from '../../lora-library'
import {
  composeQuickPrompts,
  previewResolvedPrompts,
  synthesizePrompts,
} from '../../prompt'
import { getDanbooruDb, searchTagsFor } from '../../tag-index'
import { bundleTagNames } from '../undo/library-text-adapters'
import { promptsHair, slotHair } from '../hair-info'
import { queryTool } from './query-tool'
import { ToolError } from './types'
import type { LibraryAxis, LibraryData } from '../../parts'
import type { ResolvedPrompts } from '../../prompt'
import type { AgentTool, ToolOutput } from './types'
import type { JsonValue, ToolUi } from '@/lib/agent/types'
import type { AxisValues, Condition } from '@/lib/character-parts'
import { parseAxisValues, parseOutfitEntries } from '@/lib/character-parts'
import { parsePositionSpec } from '@/lib/character-positions'
import { parseLoras } from '@/lib/loras'
import {
  paramsEngine,
  parseSceneStyle,
  sanitizeStyleChoice,
} from '@/lib/styles'
import { parseStyleParams } from '@/lib/style-bundles'
import { parseHairEntry, parseSceneHair } from '@/lib/hair'
import { effectivePresence } from '@/lib/scene-characters'

// ─── helpers ────────────────────────────────────────────────────────────────

type Obj = Record<string, unknown>

function argsObj(args: unknown): Obj {
  return args && typeof args === 'object' && !Array.isArray(args)
    ? (args as Obj)
    : {}
}

function intArg(args: unknown, key: string, required: true): number
function intArg(
  args: unknown,
  key: string,
  required?: false,
): number | undefined
function intArg(args: unknown, key: string, required = false) {
  const v = argsObj(args)[key]
  const n = typeof v === 'string' ? Number(v) : v
  if (typeof n === 'number' && Number.isInteger(n)) return n
  if (required) throw new ToolError(`"${key}" (integer) is required`)
  return undefined
}

function strArg(args: unknown, key: string): string | undefined {
  const v = argsObj(args)[key]
  return typeof v === 'string' && v.trim() ? v.trim() : undefined
}

function parseJsonObj(raw: string | null | undefined): Obj {
  if (!raw) return {}
  try {
    const v = JSON.parse(raw)
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {}
  } catch {
    return {}
  }
}

function cell(v: unknown): string {
  if (v == null) return ''
  if (typeof v === 'string') return v
  return JSON.stringify(v)
}

function kv(data: Obj): ToolUi {
  return {
    type: 'kv',
    entries: Object.entries(data)
      .filter(([, v]) => v !== undefined)
      .map(([key, v]) => ({ key, value: cell(v) })),
  }
}

function table(rows: Array<Obj>): ToolUi {
  const columns: Array<string> = []
  for (const r of rows) {
    for (const k of Object.keys(r)) if (!columns.includes(k)) columns.push(k)
  }
  return {
    type: 'table',
    columns,
    rows: rows.map((r) =>
      columns.map((c) => {
        const v = r[c]
        return v == null || typeof v === 'object' ? cell(v) : (v as JsonValue)
      }),
    ),
    truncated: false,
  }
}

function result(data: unknown, ui: ToolUi): ToolOutput {
  return { llmText: JSON.stringify(data), ui }
}

export function thumbUrl(thumbnailPath: string | null, filePath: string) {
  if (thumbnailPath) {
    return `/api/thumbnails/${thumbnailPath.replace(/^data\/thumbnails\//, '')}`
  }
  return `/api/images/${filePath.replace(/^data\/images\//, '')}`
}

const schema = (properties: Obj, required: Array<string> = []) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
})

// ─── parts naming ───────────────────────────────────────────────────────────

function axisMap(lib: LibraryData): Map<number, LibraryAxis> {
  return new Map(lib.axes.map((a) => [a.id, a]))
}

/** `{axisId: [valueId]}` → `{"View": ["Front"]}` */
function conditionNames(
  cond: Condition,
  axes: Map<number, LibraryAxis>,
): Record<string, Array<string>> {
  const out: Record<string, Array<string>> = {}
  for (const [axisId, valueIds] of Object.entries(cond)) {
    const axis = axes.get(Number(axisId))
    const name = axis?.name ?? `axis#${axisId}`
    out[name] = valueIds.map(
      (v) => axis?.values.find((x) => x.id === v)?.name ?? `value#${v}`,
    )
  }
  return out
}

/** Owner name of a local axis (undefined = global). */
function axisOwnerName(a: LibraryAxis, lib: LibraryData): string | undefined {
  if (a.ownerCharacterId != null)
    return (
      lib.characters.find((c) => c.id === a.ownerCharacterId)?.name ??
      `character#${a.ownerCharacterId}`
    )
  if (a.ownerItemId != null)
    return (
      lib.items.find((i) => i.id === a.ownerItemId)?.name ??
      `item#${a.ownerItemId}`
    )
  return undefined
}

/** `View` / `Zipper (Blazer)` — local axes carry their owner so names never collide. */
function axisLabelOf(a: LibraryAxis, lib: LibraryData): string {
  const owner = axisOwnerName(a, lib)
  return owner === undefined ? a.name : `${a.name} (${owner})`
}

/** `{axisId: valueId}` → `{"View": "Front", "Zipper (Blazer)": "Open"}` */
function axisValueNames(
  values: AxisValues,
  axes: Map<number, LibraryAxis>,
  lib: LibraryData,
): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [axisId, valueId] of Object.entries(values)) {
    const axis = axes.get(Number(axisId))
    out[axis ? axisLabelOf(axis, lib) : `axis#${axisId}`] =
      axis?.values.find((x) => x.id === valueId)?.name ?? `value#${valueId}`
  }
  return out
}

function axisOut(a: LibraryAxis, lib: LibraryData) {
  const owner =
    a.ownerCharacterId != null
      ? `character:${axisOwnerName(a, lib)}`
      : a.ownerItemId != null
        ? `item:${axisOwnerName(a, lib)}`
        : 'global'
  return {
    id: a.id,
    name: a.name,
    label: axisLabelOf(a, lib),
    owner,
    values: a.values.map((v) => ({ id: v.id, name: v.name })),
    defaultValue: a.values[0]?.name ?? null,
  }
}

function areaNames(ids: Array<number>, lib: LibraryData): Array<string> {
  return ids.map(
    (id) => lib.areas.find((a) => a.id === id)?.name ?? `area#${id}`,
  )
}

function styleNames(ids: Array<number>): Array<{ id: number; name: string }> {
  if (ids.length === 0) return []
  const rows = db
    .select({ id: styles.id, name: styles.name })
    .from(styles)
    .where(inArray(styles.id, ids))
    .all()
  return ids.map((id) => ({
    id,
    name: rows.find((r) => r.id === id)?.name ?? `(deleted style #${id})`,
  }))
}

function styleChoiceOut(raw: unknown) {
  const c = sanitizeStyleChoice(raw)
  if (c.mode === 'none') return { mode: 'none' }
  return {
    mode: c.mode,
    ...(c.mode === 'multi' && { pick: c.pick }),
    styles: styleNames(c.ids),
  }
}

function libraryFor(projectId: number | null): LibraryData {
  return loadLibraryData(projectId)
}

function outfitOut(
  raw: unknown,
  lib: LibraryData,
): Array<{ item: string; id: number; vars?: Record<string, string> }> {
  return parseOutfitEntries(raw).map((e) => ({
    id: e.id,
    item:
      lib.items.find((i) => i.id === e.id)?.name ?? `(missing item #${e.id})`,
    ...(e.vars && Object.keys(e.vars).length > 0 && { vars: e.vars }),
  }))
}

/** Scene hair setting: 'follow' | 'none' | the entry by name. */
function sceneHairOut(raw: unknown, lib: LibraryData) {
  const h = parseSceneHair(raw)
  return h === null ? 'follow' : h === 'none' ? 'none' : outfitOut([h], lib)[0]
}

/** One hair entry by name (`{item, id, vars?}`), null = none. */
function hairEntryOut(raw: unknown, lib: LibraryData) {
  const e = parseHairEntry(raw)
  return e ? outfitOut([e], lib)[0] : null
}

function promptsOut(p: ResolvedPrompts) {
  const hair = promptsHair(p.characterPrompts)
  return {
    generalPrompt: p.generalPrompt,
    negativePrompt: p.negativePrompt,
    characters: p.characterPrompts.map((c, i) => ({
      name: c.name,
      prompt: c.prompt,
      negative: c.negative,
      ...(hair[i] && { hair: hair[i] }),
      ...(c.hiddenItems?.length && {
        hiddenItemIds: c.hiddenItems.map((h) => h.itemId),
      }),
      ...(c.emptyItemIds?.length && { emptyItemIds: c.emptyItemIds }),
    })),
  }
}

// ─── tools ──────────────────────────────────────────────────────────────────

const getCurrentScreen: AgentTool = {
  name: 'get_current_screen',
  grade: 'read',
  description:
    'Get what the user is looking at in the app right now: route, breadcrumb title, open project/scene ids, library tab/item, bundle, style, gallery filters, selected gallery image ids, open image id and (on Quick Generate) a summary of the Quick Generate prompts; "names" = names of those ids, "hair" = the hair each parts character on screen ends up with ({character, name, source}). Call this first when the user says "this", "here", "current" or "this screen".',
  parameters: schema({}),
  run: async (_args, ctx) => {
    const data = ctx.screen ?? { none: true }
    return {
      llmText: JSON.stringify(data),
      ui: { type: 'screen', screen: ctx.screen },
    }
  },
}

const listProjects: AgentTool = {
  name: 'list_projects',
  grade: 'read',
  description:
    'List all projects with id, name, scene count, image count and last update time.',
  parameters: schema({}),
  run: async () => {
    const rows = db
      .select({
        id: projects.id,
        name: projects.name,
        updatedAt: projects.updatedAt,
        sceneCount: sql<number>`(SELECT count(*) FROM project_scenes ps JOIN project_scene_packs pp ON ps.project_scene_pack_id = pp.id WHERE pp.project_id = "projects"."id")`,
        imageCount: sql<number>`(SELECT count(*) FROM generated_images gi WHERE gi.project_id = "projects"."id")`,
      })
      .from(projects)
      .orderBy(desc(projects.updatedAt))
      .all()
    return result(rows, table(rows))
  },
}

const getProject: AgentTool = {
  name: 'get_project',
  grade: 'read',
  description:
    'Read one project: general prompt, negative prompt, generation parameters (model, steps, cfg, sampler, size, LoRAs…), the chosen style(s) by name, its characters (id, name, prompt, linked library character) and its scene packs with every scene id and name. Prompts may contain @{slot:name} placeholders and @{bundle:name} references; use preview_prompts for the final text.',
  parameters: schema(
    { projectId: { type: 'integer', description: 'Project id' } },
    ['projectId'],
  ),
  run: async (args) => {
    const projectId = intArg(args, 'projectId', true)
    const p = db.select().from(projects).where(eq(projects.id, projectId)).get()
    if (!p) throw new ToolError(`project ${projectId} not found`)
    const params = parseJsonObj(p.parameters)
    const style = styleChoiceOut(params.style)
    delete params.style
    delete params.comfy
    const chars = db
      .select()
      .from(characters)
      .where(eq(characters.projectId, projectId))
      .orderBy(asc(characters.slotIndex))
      .all()
    const libNames = new Map(
      db
        .select({ id: libraryCharacters.id, name: libraryCharacters.name })
        .from(libraryCharacters)
        .all()
        .map((r) => [r.id, r.name]),
    )
    const packs = db
      .select()
      .from(projectScenePacks)
      .where(eq(projectScenePacks.projectId, projectId))
      .orderBy(asc(projectScenePacks.sortOrder), asc(projectScenePacks.id))
      .all()
    const scenes = packs.length
      ? db
          .select({
            id: projectScenes.id,
            name: projectScenes.name,
            packId: projectScenes.projectScenePackId,
          })
          .from(projectScenes)
          .where(
            inArray(
              projectScenes.projectScenePackId,
              packs.map((x) => x.id),
            ),
          )
          .orderBy(asc(projectScenes.sortOrder), asc(projectScenes.id))
          .all()
      : []
    const data = {
      id: p.id,
      name: p.name,
      description: p.description ?? undefined,
      thumbnailImageId: p.thumbnailImageId ?? undefined,
      generalPrompt: p.generalPrompt ?? '',
      negativePrompt: p.negativePrompt ?? '',
      parameters: params,
      style,
      characters: chars.map((c) => ({
        id: c.id,
        name: c.name,
        prompt: c.charPrompt,
        negative: c.charNegative || undefined,
        appearance: c.appearance,
        ...(c.libraryCharacterId != null && {
          libraryCharacter: {
            id: c.libraryCharacterId,
            name: libNames.get(c.libraryCharacterId) ?? null,
          },
        }),
      })),
      packs: packs.map((pk) => ({
        id: pk.id,
        name: pk.name,
        scenes: scenes
          .filter((s) => s.packId === pk.id)
          .map((s) => ({ id: s.id, name: s.name })),
      })),
    }
    return result(
      data,
      kv({
        name: data.name,
        generalPrompt: data.generalPrompt,
        negativePrompt: data.negativePrompt,
        parameters: data.parameters,
        style: data.style,
        characters: data.characters.map((c) => c.name).join(', '),
        packs: data.packs
          .map((pk) => `${pk.name} (${pk.scenes.length})`)
          .join(', '),
      }),
    )
  },
}

const getScene: AgentTool = {
  name: 'get_scene',
  grade: 'read',
  description:
    "Read one project scene (id from get_project / the current screen): placeholder values for the general prompt, global axis values (View, Framing…) by name, scene LoRAs, the scene's style choice, image count, and per-character overrides (presence Default/On/Off/Replace, position, placeholder values, axis values, outfit, hair = follow | none | a hair item) and resolvedHair = the hair generation uses {name, source: scene | scene-outfit | slot-outfit | character | none} (null = no hair, also for Off / Replace characters).",
  parameters: schema(
    { sceneId: { type: 'integer', description: 'Project scene id' } },
    ['sceneId'],
  ),
  run: async (args) => {
    const sceneId = intArg(args, 'sceneId', true)
    const s = db
      .select({
        scene: projectScenes,
        packName: projectScenePacks.name,
        projectId: projectScenePacks.projectId,
      })
      .from(projectScenes)
      .innerJoin(
        projectScenePacks,
        eq(projectScenes.projectScenePackId, projectScenePacks.id),
      )
      .where(eq(projectScenes.id, sceneId))
      .get()
    if (!s) throw new ToolError(`scene ${sceneId} not found`)
    const lib = libraryFor(s.projectId)
    const axes = axisMap(lib)
    const imageCount =
      db
        .select({ n: sql<number>`count(*)` })
        .from(generatedImages)
        .where(eq(generatedImages.projectSceneId, sceneId))
        .get()?.n ?? 0
    const chars = db
      .select()
      .from(characters)
      .where(eq(characters.projectId, s.projectId))
      .orderBy(asc(characters.slotIndex))
      .all()
    const overrides = db
      .select()
      .from(characterSceneOverrides)
      .where(eq(characterSceneOverrides.projectSceneId, sceneId))
      .all()
    const sceneStyle = parseSceneStyle(s.scene.style)
    const data = {
      id: s.scene.id,
      name: s.scene.name,
      projectId: s.projectId,
      pack: s.packName,
      placeholders: parseJsonObj(s.scene.placeholders),
      axisValues: axisValueNames(parseAxisValues(s.scene.axisValues), axes, lib),
      loras: parseLoras(s.scene.loras),
      projectLorasOff: JSON.parse(s.scene.loraOff || '[]') as Array<string>,
      style: sceneStyle ? styleChoiceOut(sceneStyle) : 'follows project',
      imageCount,
      thumbnailImageId: s.scene.thumbnailImageId ?? undefined,
      characters: chars.map((c) => {
        const o = overrides.find((x) => x.characterId === c.id)
        return {
          characterId: c.id,
          name: c.name,
          presence:
            o?.presence ?? `default (${c.appearance === 'all' ? 'on' : 'off'})`,
          ...(o?.presence === 'replace' && {
            replacePrompt: o.replacePrompt ?? '',
            replaceNegative: o.replaceNegative ?? '',
          }),
          position: parsePositionSpec(o?.position ?? null, true) ?? 'inherit',
          placeholders: parseJsonObj(o?.placeholders),
          axisValues: axisValueNames(parseAxisValues(o?.axisValues), axes, lib),
          outfit:
            o?.outfitItemIds != null
              ? outfitOut(o.outfitItemIds, lib)
              : 'default',
          hair: sceneHairOut(o?.hair ?? null, lib),
          // What generation uses (priority: scene > scene outfit > slot outfit > library default)
          resolvedHair:
            slotHair(lib, {
              libraryCharacterId: c.libraryCharacterId,
              slotOutfit: parseOutfitEntries(c.outfitItemIds),
              sceneOutfit:
                o?.outfitItemIds != null
                  ? parseOutfitEntries(o.outfitItemIds)
                  : null,
              sceneHair: parseSceneHair(o?.hair ?? null),
              presence: effectivePresence(c.appearance, o?.presence ?? null),
            }) ?? null,
        }
      }),
    }
    return result(
      data,
      kv({
        name: data.name,
        pack: data.pack,
        placeholders: data.placeholders,
        axisValues: data.axisValues,
        style: data.style,
        loras: data.loras.length ? data.loras : undefined,
        images: data.imageCount,
        characters: data.characters,
      }),
    )
  },
}

const getCharacter: AgentTool = {
  name: 'get_character',
  grade: 'read',
  description:
    'Read one project character slot (id from get_project): name, prompt, negative, default position, appearance (all scenes / selected scenes), linked library character (with its default hair), default outfit items, hair (the hair it wears without scene settings: {name, source}), local axis defaults and LoRAs.',
  parameters: schema(
    { characterId: { type: 'integer', description: 'Project character id' } },
    ['characterId'],
  ),
  run: async (args) => {
    const id = intArg(args, 'characterId', true)
    const c = db.select().from(characters).where(eq(characters.id, id)).get()
    if (!c) throw new ToolError(`character ${id} not found`)
    const lib = libraryFor(c.projectId)
    const axes = axisMap(lib)
    const libChar =
      c.libraryCharacterId != null
        ? lib.characters.find((x) => x.id === c.libraryCharacterId)
        : undefined
    const data = {
      id: c.id,
      projectId: c.projectId,
      name: c.name,
      prompt: c.charPrompt,
      negative: c.charNegative,
      position: parsePositionSpec(c.position) ?? { mode: 'ai' },
      appearance: c.appearance,
      libraryCharacter: libChar
        ? {
            id: libChar.id,
            name: libChar.name,
            defaultHair: hairEntryOut(libChar.defaultHair, lib),
          }
        : null,
      outfit: outfitOut(c.outfitItemIds, lib),
      // Without scene settings (a scene may pick another hair: get_scene)
      hair:
        slotHair(lib, {
          libraryCharacterId: c.libraryCharacterId,
          slotOutfit: parseOutfitEntries(c.outfitItemIds),
        }) ?? null,
      axisValues: axisValueNames(parseAxisValues(c.axisValues), axes, lib),
      loras: parseLoras(c.loras),
    }
    return result(data, kv(data))
  },
}

const listLibrary: AgentTool = {
  name: 'list_library',
  grade: 'read',
  description:
    'List the character-parts library. kind = "characters" (library characters, with their default hair), "outfits" (outfit items with areas and variables; hair items are not in this list), "hair" (hair items: kind hair, at most one per character — see create_outfit_item), "presets" (outfit presets = ordered item lists with variable values), "axes" (global and local axes with value ids; the first value is the default; local axes are labelled "Name (Owner)") or "areas" (body areas as a tree: sub-areas under their parent). The global library always; with projectId (default: the project on screen) also that project\'s detached project-only copies (projectOnly = true).',
  parameters: schema(
    {
      kind: {
        type: 'string',
        enum: ['characters', 'outfits', 'hair', 'presets', 'axes', 'areas'],
      },
      projectId: {
        type: 'integer',
        description: 'Include this project\'s project-only copies',
      },
    },
    ['kind'],
  ),
  run: async (args, ctx) => {
    const kind = strArg(args, 'kind')
    const pid = intArg(args, 'projectId') ?? ctx.screen?.projectId ?? null
    const lib = libraryFor(pid)
    const itemName = (id: number) =>
      lib.items.find((i) => i.id === id)?.name ?? `#${id}`
    let rows: Array<Obj>
    if (kind === 'characters') {
      rows = lib.characters.map((c) => ({
        id: c.id,
        name: c.name,
        fragments: c.fragments.length,
        ...(c.projectId != null && { projectOnly: true }),
        ...(c.loras?.length && { loras: c.loras.length }),
        ...(c.defaultHair && {
          defaultHair: `${itemName(c.defaultHair.id)}#${c.defaultHair.id}`,
        }),
      }))
    } else if (kind === 'outfits' || kind === 'hair') {
      const want = kind === 'hair' ? 'hair' : 'outfit'
      rows = lib.items.filter((i) => i.kind === want).map((i) => ({
        id: i.id,
        name: i.name,
        fragments: i.fragments.length,
        areas: areaNames(i.areaIds, lib).join(', '),
        ...(i.variables.length && {
          variables: i.variables
            .map((v) => (v.default ? `${v.name}=${v.default}` : v.name))
            .join(', '),
        }),
        ...(i.projectId != null && { projectOnly: true }),
      }))
    } else if (kind === 'presets') {
      rows = lib.presets.map((p) => ({
        id: p.id,
        name: p.name,
        items: p.entries
          .map((e) => {
            const vars = Object.entries(e.vars ?? {})
            const hair = lib.items.some((i) => i.id === e.id && i.kind === 'hair')
            return `${hair ? 'hair: ' : ''}${itemName(e.id)}#${e.id}${
              vars.length ? ` {${vars.map(([k, v]) => `${k}=${v}`).join(', ')}}` : ''
            }`
          })
          .join(', '),
      }))
    } else if (kind === 'axes') {
      rows = lib.axes.map((a) => {
        const o = axisOut(a, lib)
        return {
          ...o,
          values: o.values.map((v) => `${v.name}#${v.id}`).join(', '),
        }
      })
    } else if (kind === 'areas') {
      const tops = lib.areas.filter((a) => a.parentId == null)
      rows = tops.flatMap((t) => [
        { id: t.id, name: t.name, parent: null },
        ...lib.areas
          .filter((a) => a.parentId === t.id)
          .map((a) => ({ id: a.id, name: a.name, parent: t.name })),
      ])
    } else {
      throw new ToolError(
        'kind must be characters, outfits, hair, presets, axes or areas',
      )
    }
    return result(rows, table(rows))
  },
}

const getPreset: AgentTool = {
  name: 'get_preset',
  grade: 'read',
  description:
    'Read an outfit preset (by id or name): its ordered outfit items with ids and per-entry variable values (and each item\'s variables with defaults), thumbnail image id and linked image count.',
  parameters: schema({
    id: { type: 'integer', description: 'Preset id' },
    name: { type: 'string', description: 'Preset name' },
  }),
  run: async (args, ctx) => {
    const id = intArg(args, 'id')
    const name = argsObj(args).name
    const lib = libraryFor(ctx.screen?.projectId ?? null)
    const p =
      id !== undefined
        ? lib.presets.find((x) => x.id === id)
        : typeof name === 'string'
          ? lib.presets.find(
              (x) => x.name.toLowerCase() === name.trim().toLowerCase(),
            )
          : undefined
    if (!p)
      throw new ToolError(
        `Unknown preset. Presets: ${
          lib.presets.map((x) => `${x.id}: ${x.name}`).join(', ') || '(none)'
        }`,
      )
    const data = {
      id: p.id,
      name: p.name,
      description: p.description ?? undefined,
      items: p.entries.map((e) => {
        const it = lib.items.find((i) => i.id === e.id)
        return {
          id: e.id,
          item: it?.name ?? `(missing item #${e.id})`,
          ...(it?.kind === 'hair' && { kind: 'hair' }),
          ...(e.vars && Object.keys(e.vars).length > 0 && { vars: e.vars }),
          ...(it?.variables.length && { variables: it.variables }),
        }
      }),
      thumbnailImageId: p.thumbnailImageId,
      imageCount: p.imageCount,
    }
    return result(data, kv(data))
  },
}

const listLoras: AgentTool = {
  name: 'list_loras',
  grade: 'read',
  description:
    'List the LoRAs (the ComfyUI LoRA list, or the loras folder when ComfyUI is off): name (use it in LoRA arguments), keywords ("on" = turned on by default when added), default strength, memo, image count and whether the file is missing. "query" filters by name or keyword. LoRAs apply only with the ComfyUI engine.',
  parameters: schema({
    query: { type: 'string', description: 'Filter (name or keyword)' },
  }),
  run: async (args) => {
    const q = (strArg(args, 'query') ?? '').trim().toLowerCase()
    const list = await listLoraItems()
    const items = list.items.filter(
      (i) =>
        !q ||
        i.name.toLowerCase().includes(q) ||
        i.triggers.some((t) => t.text.toLowerCase().includes(q)),
    )
    const rows = items.slice(0, 200).map((i) => ({
      name: i.name,
      keywords: i.triggers
        .map((t) => (t.defaultOn ? `${t.text} (on)` : t.text))
        .join(', '),
      defaultStrength: i.defaultStrength,
      ...(i.memo && { memo: i.memo }),
      images: i.imageCount,
      ...(i.missing && { missing: true }),
    }))
    const data = {
      available: list.available,
      total: items.length,
      ...(items.length > rows.length && { shown: rows.length }),
      loras: rows,
    }
    return result(data, table(rows))
  },
}

function fragmentsOut(
  frags: LibraryData['characters'][number]['fragments'],
  axes: Map<number, LibraryAxis>,
  lib: LibraryData,
) {
  return frags.map((f) => ({
    id: f.id,
    text: f.text,
    conditions: conditionNames(f.conditions, axes),
    ...(f.areaIds.length > 0 && { areas: areaNames(f.areaIds, lib) }),
  }))
}

function libraryOwnerProject(
  table_: typeof libraryCharacters | typeof outfitItems,
  id: number,
): number | null | undefined {
  const row = db
    .select({ projectId: table_.projectId })
    .from(table_)
    .where(eq(table_.id, id))
    .get()
  return row ? row.projectId : undefined
}

const getLibraryCharacter: AgentTool = {
  name: 'get_library_character',
  grade: 'read',
  description:
    'Read a library character: its fragments (prompt pieces) with conditions written as axis/value names (e.g. {"View": ["Front"]}; empty = always included), its default hair (a hair item worn unless an outfit or scene picks another), its local axes and LoRAs. Fragments whose conditions match the scene axis values are joined into @{char}.',
  parameters: schema(
    { id: { type: 'integer', description: 'Library character id' } },
    ['id'],
  ),
  run: async (args) => {
    const id = intArg(args, 'id', true)
    const owner = libraryOwnerProject(libraryCharacters, id)
    if (owner === undefined)
      throw new ToolError(`library character ${id} not found`)
    const lib = libraryFor(owner)
    const c = lib.characters.find((x) => x.id === id)
    if (!c) throw new ToolError(`library character ${id} not found`)
    const axes = axisMap(lib)
    const data = {
      id: c.id,
      name: c.name,
      description: c.description ?? undefined,
      projectOnly: c.projectId != null,
      defaultHair: hairEntryOut(c.defaultHair, lib),
      fragments: fragmentsOut(c.fragments, axes, lib),
      localAxes: lib.axes
        .filter((a) => a.ownerCharacterId === c.id)
        .map((a) => axisOut(a, lib)),
      globalAxes: lib.axes
        .filter((a) => a.ownerCharacterId == null && a.ownerItemId == null)
        .map((a) => axisOut(a, lib)),
      loras: c.loras ?? [],
    }
    return result(
      data,
      kv({
        name: data.name,
        defaultHair: data.defaultHair ?? undefined,
        fragments: data.fragments,
        localAxes: data.localAxes.length ? data.localAxes : undefined,
        loras: data.loras.length ? data.loras : undefined,
      }),
    )
  },
}

const getOutfitItem: AgentTool = {
  name: 'get_outfit_item',
  grade: 'read',
  description:
    'Read an outfit item: kind (outfit | hair; a hair item never covers others and a character wears at most one), item-level conditions, body areas it occupies, cover rules (which areas it hides under which conditions), variables (@{var:name} with defaults) and its fragments with conditions as axis/value names (e.g. {"View": ["Back"]}).',
  parameters: schema(
    { id: { type: 'integer', description: 'Outfit item id' } },
    ['id'],
  ),
  run: async (args) => {
    const id = intArg(args, 'id', true)
    const owner = libraryOwnerProject(outfitItems, id)
    if (owner === undefined) throw new ToolError(`outfit item ${id} not found`)
    const lib = libraryFor(owner)
    const it = lib.items.find((x) => x.id === id)
    if (!it) throw new ToolError(`outfit item ${id} not found`)
    const axes = axisMap(lib)
    const data = {
      id: it.id,
      name: it.name,
      description: it.description ?? undefined,
      projectOnly: it.projectId != null,
      kind: it.kind,
      conditions: conditionNames(it.conditions, axes),
      areas: areaNames(it.areaIds, lib),
      coverRules: it.coverRules.map((r) => ({
        conditions: conditionNames(r.conditions, axes),
        covers: areaNames(r.areaIds, lib),
      })),
      variables: it.variables,
      fragments: fragmentsOut(it.fragments, axes, lib),
      localAxes: lib.axes
        .filter((a) => a.ownerItemId === it.id)
        .map((a) => axisOut(a, lib)),
      globalAxes: lib.axes
        .filter((a) => a.ownerCharacterId == null && a.ownerItemId == null)
        .map((a) => axisOut(a, lib)),
    }
    return result(
      data,
      kv({
        name: data.name,
        kind: data.kind === 'hair' ? 'hair' : undefined,
        conditions: Object.keys(data.conditions).length
          ? data.conditions
          : undefined,
        areas: data.areas.join(', '),
        coverRules: data.coverRules.length ? data.coverRules : undefined,
        variables: data.variables.length ? data.variables : undefined,
        fragments: data.fragments,
      }),
    )
  },
}

const getBundle: AgentTool = {
  name: 'get_bundle',
  grade: 'read',
  description:
    'Read a prompt bundle by name (the name used in @{bundle:name}): kind (text = fixed snippet, wildcard = one option per line), content, wildcard mode, description, tags and thumbnail image id.',
  parameters: schema({ name: { type: 'string', description: 'Bundle name' } }, [
    'name',
  ]),
  run: async (args) => {
    const name = strArg(args, 'name')
    if (!name) throw new ToolError('"name" is required')
    const b = db
      .select()
      .from(promptBundles)
      .where(eq(promptBundles.name, name))
      .get()
    if (!b) {
      const names = db
        .select({ name: promptBundles.name })
        .from(promptBundles)
        .all()
        .map((r) => r.name)
      throw new ToolError(
        `bundle "${name}" not found. Existing bundles: ${names.slice(0, 100).join(', ')}`,
      )
    }
    const data = {
      id: b.id,
      name: b.name,
      kind: b.kind,
      description: b.description ?? undefined,
      content: b.content,
      ...(b.kind === 'wildcard' && { wildcardMode: b.wildcardMode }),
      tags: bundleTagNames(b.id),
      thumbnailImageId: b.thumbnailImageId ?? undefined,
    }
    return result(data, kv(data))
  },
}

const getStyle: AgentTool = {
  name: 'get_style',
  grade: 'read',
  description:
    'Read a style (그림체) by id or name: engine (nai | comfyui — a style only applies to generations of its own engine), prompt (put in front of the general prompt), negative (appended), settings (size, steps, cfg, sampler…) and LoRAs (ComfyUI only). Call with neither to list all styles.',
  parameters: schema({
    id: { type: 'integer', description: 'Style id' },
    name: { type: 'string', description: 'Style name' },
  }),
  run: async (args) => {
    const id = intArg(args, 'id')
    const name = strArg(args, 'name')
    if (id === undefined && !name) {
      const rows = db
        .select({
          id: styles.id,
          name: styles.name,
          engine: styles.engine,
          prompt: styles.prompt,
        })
        .from(styles)
        .orderBy(asc(styles.sortOrder), asc(styles.id))
        .all()
      return result(rows, table(rows))
    }
    const s = db
      .select()
      .from(styles)
      .where(id !== undefined ? eq(styles.id, id) : eq(styles.name, name!))
      .get()
    if (!s) throw new ToolError(`style ${id ?? `"${name}"`} not found`)
    const data = {
      id: s.id,
      name: s.name,
      engine: s.engine,
      prompt: s.prompt,
      negative: s.negative,
      settings: parseStyleParams(s.params),
      loras: parseLoras(s.loras),
      thumbnailImageId: s.thumbnailImageId ?? undefined,
    }
    return result(data, kv(data))
  },
}

const previewPrompts: AgentTool = {
  name: 'preview_prompts',
  grade: 'read',
  description:
    'Final composed prompts for a project scene exactly as generation would build them (bundles and placeholders resolved, character parts composed, style prompt in front). Wildcards are shown as {a | b}. Parts characters also show the hair used: {name, source: scene | scene-outfit | slot-outfit | character | none}.',
  parameters: schema(
    {
      projectId: { type: 'integer' },
      sceneId: { type: 'integer', description: 'Project scene id' },
    },
    ['projectId', 'sceneId'],
  ),
  run: async (args) => {
    const projectId = intArg(args, 'projectId', true)
    const sceneId = intArg(args, 'sceneId', true)
    let p: ResolvedPrompts
    try {
      p = previewResolvedPrompts(synthesizePrompts(projectId, sceneId))
    } catch (e) {
      throw new ToolError(e instanceof Error ? e.message : String(e))
    }
    const data = promptsOut(p)
    return result(
      data,
      kv({
        generalPrompt: data.generalPrompt,
        negativePrompt: data.negativePrompt,
        ...Object.fromEntries(
          data.characters.flatMap((c) => [
            [`character · ${c.name}`, c.prompt],
            ...(c.hair
              ? [[`hair · ${c.name}`, `${c.hair.name ?? '(none)'} (${c.hair.source})`]]
              : []),
          ]),
        ),
      }),
    )
  },
}

const previewQuick: AgentTool = {
  name: 'preview_quick',
  grade: 'read',
  description:
    "Final composed prompts of the user's Quick Generate screen (from the latest screen report), with character parts and bundles resolved (parts characters show their hair {name, source}). Returns {none:true} when no Quick Generate state was reported.",
  parameters: schema({}),
  run: async (_args, ctx) => {
    const q = ctx.screen?.quick
    if (!q) return result({ none: true }, { type: 'text', text: 'none' })
    const params = (q.parameters ?? {}) as Obj
    const extra = q as unknown as Obj
    const p = previewResolvedPrompts(
      composeQuickPrompts({
        generalPrompt: q.prompt ?? '',
        negativePrompt: q.negative ?? '',
        characters: (q.characters ?? []).map((c) => {
          const cx = c as unknown as Obj
          return {
            name: c.name,
            prompt: c.prompt ?? '',
            negative: c.negative ?? '',
            ...(typeof cx.libraryCharacterId === 'number' && {
              libraryCharacterId: cx.libraryCharacterId,
            }),
            ...(Array.isArray(cx.outfit) && {
              outfit: parseOutfitEntries(cx.outfit),
            }),
            ...(cx.axisValues != null && {
              axisValues: parseAxisValues(cx.axisValues),
            }),
          }
        }),
        globalAxisValues: parseAxisValues(extra.globalAxisValues ?? {}),
        style: sanitizeStyleChoice(params.style),
        engine: paramsEngine(params),
      }),
    )
    const data = promptsOut(p)
    return result(
      data,
      kv({
        generalPrompt: data.generalPrompt,
        negativePrompt: data.negativePrompt,
        ...Object.fromEntries(
          data.characters.flatMap((c) => [
            [`character · ${c.name}`, c.prompt],
            ...(c.hair
              ? [[`hair · ${c.name}`, `${c.hair.name ?? '(none)'} (${c.hair.source})`]]
              : []),
          ]),
        ),
      }),
    )
  },
}

const searchTags: AgentTool = {
  name: 'search_tags',
  grade: 'read',
  description:
    'Search Danbooru tags (the vocabulary NAI understands) by English text or Korean keyword. Returns tag names with post counts and category. Returns {tagData:false} when the tag database is not installed.',
  parameters: schema(
    {
      query: { type: 'string' },
      limit: {
        type: 'integer',
        description: 'Max results (default 20, max 50)',
      },
    },
    ['query'],
  ),
  run: async (args) => {
    const query = strArg(args, 'query')
    if (!query) throw new ToolError('"query" is required')
    if (!getDanbooruDb()) {
      return result(
        { tagData: false },
        { type: 'text', text: 'tag data not installed' },
      )
    }
    const limit = Math.min(Math.max(intArg(args, 'limit') ?? 20, 1), 50)
    const rows = searchTagsFor(query, 'all', limit)
      .slice(0, limit)
      .map((r) => ({
        tag: r.name,
        posts: r.postCount,
        category: r.fine || r.top,
        ...(r.via && { via: r.via }),
      }))
    return result(rows, table(rows))
  },
}

const MAX_VIEW = 8

const viewImages: AgentTool = {
  name: 'view_images',
  grade: 'read',
  description:
    "Look at generated gallery images (max 8 per call). Give image ids, or filters: projectId, sceneId (project scene), favorites, latest (newest n, default 4). Returns each image's metadata (scene, seed, prompts, key parameters, rating, favorite) and, when the model has vision, the pictures themselves in a following message.",
  parameters: schema({
    ids: { type: 'array', items: { type: 'integer' }, maxItems: MAX_VIEW },
    projectId: { type: 'integer' },
    sceneId: { type: 'integer', description: 'Project scene id' },
    favorites: { type: 'boolean' },
    latest: { type: 'integer', description: 'Newest n images (max 8)' },
  }),
  run: async (args, ctx) => {
    const a = argsObj(args)
    const ids = Array.isArray(a.ids)
      ? a.ids
          .map((x) => Number(x))
          .filter((n) => Number.isInteger(n) && n > 0)
          .slice(0, MAX_VIEW)
      : []
    const conds = []
    if (ids.length) conds.push(inArray(generatedImages.id, ids))
    const projectId = intArg(args, 'projectId')
    const sceneId = intArg(args, 'sceneId')
    if (projectId !== undefined)
      conds.push(eq(generatedImages.projectId, projectId))
    if (sceneId !== undefined)
      conds.push(eq(generatedImages.projectSceneId, sceneId))
    if (a.favorites === true) conds.push(eq(generatedImages.isFavorite, 1))
    const limit = ids.length
      ? MAX_VIEW
      : Math.min(Math.max(intArg(args, 'latest') ?? 4, 1), MAX_VIEW)
    const rows = db
      .select({
        img: generatedImages,
        sceneName: projectScenes.name,
      })
      .from(generatedImages)
      .leftJoin(
        projectScenes,
        eq(generatedImages.projectSceneId, projectScenes.id),
      )
      .where(conds.length ? and(...conds) : undefined)
      .orderBy(desc(generatedImages.id))
      .limit(limit)
      .all()
    if (rows.length === 0) {
      return result(
        { images: [], note: 'no matching images' },
        { type: 'text', text: 'no images' },
      )
    }
    const summaries = rows.map(({ img, sceneName }) => {
      const meta = parseJsonObj(img.metadata)
      const prompts = (meta.prompts ?? {}) as Obj
      const params = (meta.parameters ?? {}) as Obj
      const chars = Array.isArray(prompts.characterPrompts)
        ? (prompts.characterPrompts as Array<Obj>).map((c) => ({
            name: c.name,
            prompt: c.prompt,
          }))
        : []
      return {
        id: img.id,
        projectId: img.projectId,
        scene: sceneName ?? undefined,
        seed: img.seed,
        generalPrompt: prompts.generalPrompt,
        negativePrompt: prompts.negativePrompt,
        ...(chars.length > 0 && { characters: chars }),
        params: {
          model: params.model,
          size:
            params.width && params.height
              ? `${params.width}x${params.height}`
              : undefined,
          steps: params.steps,
          cfg: params.scale,
          sampler: params.sampler,
        },
        ...(meta.style != null && { style: meta.style }),
        rating: img.rating ?? undefined,
        favorite: img.isFavorite === 1,
        createdAt: img.createdAt,
        width: Number(params.width) || 0,
        height: Number(params.height) || 0,
        thumb: thumbUrl(img.thumbnailPath, img.filePath),
      }
    })
    const llm = summaries.map(
      ({ thumb: _t, width: _w, height: _h, ...rest }) => rest,
    )
    return {
      llmText: JSON.stringify({
        images: llm,
        ...(ctx.vision
          ? { note: 'The pictures follow in the next message, in this order.' }
          : { note: 'Pictures are not attached (vision is off).' }),
      }),
      ui: {
        type: 'images',
        images: summaries.map((s) => ({
          id: s.id,
          thumb: s.thumb,
          w: s.width,
          h: s.height,
          sentAsImage: ctx.vision,
        })),
      },
      ...(ctx.vision && { images: summaries.map((s) => s.id) }),
    }
  },
}

export const READ_TOOLS: Array<AgentTool> = [
  getCurrentScreen,
  listProjects,
  getProject,
  getScene,
  getCharacter,
  listLibrary,
  getPreset,
  listLoras,
  getLibraryCharacter,
  getOutfitItem,
  getBundle,
  getStyle,
  previewPrompts,
  previewQuick,
  searchTags,
  viewImages,
  queryTool,
]

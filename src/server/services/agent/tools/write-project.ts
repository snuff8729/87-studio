/**
 * Write tools — project and project characters (Task 6). Writes go through
 * `services/writes/*` (the same code the server fns run); undo adapters live
 * in `../undo/project-adapters.ts`.
 */
import { asc, desc, eq, inArray } from 'drizzle-orm'
import { db } from '../../../db'
import {
  characters,
  generatedImages,
  projects,
  styles,
} from '../../../db/schema'
import * as characterWrites from '../../writes/characters'
import * as projectWrites from '../../writes/projects'
import {
  characterFull,
  characterRow,
  characterSnapshot,
  projectRow,
  projectSnapshot,
} from '../undo/project-adapters'
import {
  S,
  applyMap,
  changeLabel,
  changedKeys,
  defineWriteTool,
  diffEntries,
  fieldLabel,
  kindLabel,
  localeOf,
  objArg,
  optName,
  optText,
  parseObj,
  pick,
  reqInt,
  reqName,
  resolveRef,
  schema,
  strList,
  toJson,
  tr,
  unknownRef,
} from './write-helpers'
import {
  SLOT_PARTS_SCHEMA,
  clearedOverrideOutfits,
  partsDiff,
  slotPartsNext,
  writeSlotParts,
} from './slot-parts'
import { ToolError } from './types'
import type { Json, Locale, Obj } from './write-helpers'
import type { WriteTool } from './write-types'
import type { PositionSpec } from '@/lib/character-positions'
import type { StyleChoice } from '@/lib/styles'
import { PARAMETER_KEYS } from '@/lib/agent/client-actions'
import { parsePositionSpec } from '@/lib/character-positions'
import { sanitizeStyleChoice } from '@/lib/styles'

// ─── lookups ────────────────────────────────────────────────────────────────

export function projectOrThrow(id: number) {
  const p = projectRow(id)
  if (p) return p
  const list = db
    .select({ id: projects.id, name: projects.name })
    .from(projects)
    .orderBy(desc(projects.updatedAt))
    .all()
  throw unknownRef('project id', id, list)
}

export function characterOrThrow(id: number, projectId?: number) {
  const c = characterRow(id)
  if (c) return c
  const list = db
    .select({ id: characters.id, name: characters.name })
    .from(characters)
    .where(projectId ? eq(characters.projectId, projectId) : undefined)
    .orderBy(asc(characters.projectId), asc(characters.slotIndex))
    .all()
  throw unknownRef('character id', id, list)
}

export const projectHref = (id: number) => `/workspace/${id}`

/** A gallery image of the project (thumbnail choice). */
export function projectImageOrThrow(projectId: number, imageId: number) {
  const img = db
    .select({ id: generatedImages.id, projectId: generatedImages.projectId })
    .from(generatedImages)
    .where(eq(generatedImages.id, imageId))
    .get()
  if (img && img.projectId === projectId) return img
  const list = db
    .select({ id: generatedImages.id })
    .from(generatedImages)
    .where(eq(generatedImages.projectId, projectId))
    .orderBy(desc(generatedImages.id))
    .limit(11)
    .all()
    .map((r) => ({ id: r.id, name: `image #${r.id}` }))
  throw unknownRef('image id (of this project)', imageId, list)
}

/** Styles by id or name → ids (errors list valid styles). */
export function resolveStyles(refs: Array<unknown>): Array<number> {
  const rows = db
    .select({ id: styles.id, name: styles.name })
    .from(styles)
    .orderBy(asc(styles.sortOrder), asc(styles.id))
    .all()
  return refs.map((r) => resolveRef('style', r, rows).id)
}

/** `{mode, styles, pick}` args → a sanitized StyleChoice. */
export function styleChoiceArg(o: Obj): StyleChoice {
  const mode = o.mode
  if (mode !== 'none' && mode !== 'single' && mode !== 'multi')
    throw new ToolError('"mode" must be "none", "single" or "multi"')
  if (mode === 'none') return sanitizeStyleChoice({ mode: 'none' })
  const refs = Array.isArray(o.styles) ? o.styles : []
  if (refs.length === 0)
    throw new ToolError(`"styles" (ids or names) is required for mode ${mode}`)
  if (mode === 'single' && refs.length > 1)
    throw new ToolError('mode "single" takes exactly one style')
  const pickArg = o.pick === undefined ? 'random' : o.pick
  if (pickArg !== 'random' && pickArg !== 'sequential')
    throw new ToolError('"pick" must be "random" or "sequential"')
  return sanitizeStyleChoice({ mode, ids: resolveStyles(refs), pick: pickArg })
}

/** Readable style choice for diffs: `single: Watercolor`. */
export function styleChoiceText(v: Json | undefined): string | null {
  if (v === null || v === undefined) return null
  const c = sanitizeStyleChoice(v)
  if (c.mode === 'none') return 'none'
  const names = c.ids.length
    ? db
        .select({ id: styles.id, name: styles.name })
        .from(styles)
        .where(inArray(styles.id, c.ids))
        .all()
    : []
  const list = c.ids
    .map((id) => names.find((n) => n.id === id)?.name ?? `#${id}`)
    .join(', ')
  return `${c.mode}${c.mode === 'multi' ? ` (${c.pick})` : ''}: ${list}`
}

// ─── project ────────────────────────────────────────────────────────────────

/** One project update: flat before/after of the touched keys → plan. */
function projectPlan(
  l: Locale,
  id: number,
  next: Record<string, Json>,
  summary: string,
) {
  const p = projectOrThrow(id)
  const cur = projectSnapshot(id) ?? {}
  const keys = changedKeys(pick(cur, Object.keys(next)), next)
  const before = pick(cur, keys)
  const after = pick(next, keys)
  const target = kindLabel(l, 'project', p.name)
  const entries = diffEntries(l, before, after).map((e) =>
    e.label === fieldLabel(l, 'parameters.style')
      ? {
          ...e,
          before: styleChoiceText(before['parameters.style']),
          after: styleChoiceText(after['parameters.style']),
        }
      : e,
  )
  return {
    display: {
      verb: 'update' as const,
      target,
      summary: summary || keys.map((k) => fieldLabel(l, k)).join(', '),
      href: projectHref(id),
    },
    entries,
    note: keys.length === 0 ? tr(l, 'No change', '바뀌는 것 없음') : undefined,
    run: async () => {
      if (keys.length > 0) {
        const upd: Parameters<typeof projectWrites.updateProject>[0] = { id }
        for (const k of ['name', 'generalPrompt', 'negativePrompt'] as const)
          if (k in after) upd[k] = String(after[k] ?? '')
        if ('description' in after)
          upd.description = (after.description ?? null) as unknown as string
        if ('thumbnailImageId' in after)
          upd.thumbnailImageId = (after.thumbnailImageId ?? null) as
            | number
            | null
        const params = Object.fromEntries(
          keys
            .filter((k) => k.startsWith('parameters.'))
            .map((k) => [k.slice('parameters.'.length), after[k]]),
        )
        if (Object.keys(params).length > 0) {
          const row = projectRow(id)
          upd.parameters = JSON.stringify(
            applyMap(parseObj(row?.parameters), params),
          )
        }
        await projectWrites.updateProject(upd)
      }
      return {
        llm: { ok: true, projectId: id, changed: keys },
        changes: keys.length
          ? [
              {
                targetType: 'project' as const,
                targetId: String(id),
                targetLabel: changeLabel(
                  target,
                  keys.map((k) => fieldLabel(l, k)),
                ),
                op: 'update' as const,
                before,
                after,
                undoable: true,
              },
            ]
          : [],
        broadcast: [
          { type: 'project' as const, id: String(id), projectId: id },
        ],
      }
    },
  }
}

const updateProject = defineWriteTool({
  name: 'update_project',
  description:
    "Change a project's name, description, thumbnail, general prompt and/or negative prompt. Pass only the fields to change; the text REPLACES the current value (read it first with get_project when editing part of a prompt). Prompts use NAI syntax (Danbooru tags, `1.2::tag::` weights, `@{slot:name}` placeholders, `@{bundle:name}` references). thumbnailImageId = one of the project's gallery images shown as its cover (null = automatic: the newest image).",
  parameters: schema(
    {
      projectId: S.int('Project id'),
      name: S.str('New project name'),
      description: S.str('Project description ("" clears it)'),
      thumbnailImageId: {
        type: ['integer', 'null'],
        description:
          'Cover image: a gallery image id of this project; null = automatic',
      },
      generalPrompt: S.str('Full new general (positive) prompt'),
      negativePrompt: S.str('Full new negative prompt'),
    },
    ['projectId'],
  ),
  grade: 'write',
  planKind: 'project',
  plan: (o, ctx) => {
    const l = localeOf(ctx)
    const id = reqInt(o, 'projectId')
    const next: Record<string, Json> = {}
    const name = optName(o, 'name')
    if (name !== undefined) next.name = name
    for (const k of ['generalPrompt', 'negativePrompt']) {
      const v = optText(o, k)
      if (v !== undefined) next[k] = v
    }
    const description = optText(o, 'description')
    if (description !== undefined)
      next.description = description === '' ? null : description
    if (o.thumbnailImageId !== undefined) {
      const img =
        o.thumbnailImageId === null ? null : reqInt(o, 'thumbnailImageId')
      if (img !== null) projectImageOrThrow(id, img)
      next.thumbnailImageId = img
    }
    if (Object.keys(next).length === 0)
      throw new ToolError(
        'Nothing to change: pass name, description, thumbnailImageId, generalPrompt or negativePrompt',
      )
    return Promise.resolve(projectPlan(l, id, next, ''))
  },
})

const PROJECT_PARAM_KEYS = PARAMETER_KEYS.filter(
  (k) => k !== 'style' && k !== 'filenameTemplate' && k !== 'loras',
)

const updateProjectParameters = defineWriteTool({
  name: 'update_project_parameters',
  description: `Change generation parameters of a project (merged into the stored parameters JSON). "set" = {key: value}, "unset" = keys to remove (back to the default). Allowed keys: ${PROJECT_PARAM_KEYS.join(', ')}. Examples: {"steps": 28, "scale": 5, "width": 832, "height": 1216, "sampler": "k_euler_ancestral", "model": "nai-diffusion-4-5-full"}. Use set_project_style for the style choice and set_project_loras for LoRAs.`,
  parameters: schema(
    {
      projectId: S.int('Project id'),
      set: { type: 'object', description: 'Parameter values to set' },
      unset: S.strs('Parameter keys to remove'),
    },
    ['projectId'],
  ),
  grade: 'write',
  planKind: 'project',
  plan: (o, ctx) => {
    const l = localeOf(ctx)
    const id = reqInt(o, 'projectId')
    const set = objArg(o, 'set') ?? {}
    const unset = strList(o, 'unset') ?? []
    const next: Record<string, Json> = {}
    for (const k of [...Object.keys(set), ...unset]) {
      if (!(PROJECT_PARAM_KEYS as ReadonlyArray<string>).includes(k))
        throw new ToolError(
          `Unknown parameter "${k}". Allowed: ${PROJECT_PARAM_KEYS.join(', ')}`,
        )
    }
    for (const [k, v] of Object.entries(set))
      next[`parameters.${k}`] = toJson(v)
    for (const k of unset) next[`parameters.${k}`] = null
    if (Object.keys(next).length === 0)
      throw new ToolError('Nothing to change: pass "set" and/or "unset"')
    return Promise.resolve(projectPlan(l, id, next, ''))
  },
})

const STYLE_CHOICE_PROPS = {
  mode: {
    type: 'string',
    enum: ['none', 'single', 'multi'],
    description:
      'none = no style, single = one style, multi = several (one picked per image)',
  },
  styles: {
    type: 'array',
    items: { type: ['integer', 'string'] },
    description: 'Style ids or names (single: exactly one)',
  },
  pick: {
    type: 'string',
    enum: ['random', 'sequential'],
    description: 'multi: how a style is picked per image (default random)',
  },
}

const setProjectStyle = defineWriteTool({
  name: 'set_project_style',
  description:
    "Set a project's style (그림체) choice — parameters.style. A style is a prompt + negative + settings preset (create one with create_style). Scenes follow this unless they have their own (set_scene_style).",
  parameters: schema(
    { projectId: S.int('Project id'), ...STYLE_CHOICE_PROPS },
    ['projectId', 'mode'],
  ),
  grade: 'write',
  planKind: 'project',
  plan: (o, ctx) => {
    const l = localeOf(ctx)
    const id = reqInt(o, 'projectId')
    projectOrThrow(id)
    const choice = styleChoiceArg(o)
    return Promise.resolve(
      projectPlan(
        l,
        id,
        {
          'parameters.style': toJson(choice),
        },
        styleChoiceText(toJson(choice)) ?? '',
      ),
    )
  },
})

// ─── characters ─────────────────────────────────────────────────────────────

function positionArg(v: unknown): PositionSpec | null {
  if (v === null) return null
  const p = parsePositionSpec(v)
  if (!p)
    throw new ToolError(
      'position must be {"mode":"ai"} | {"mode":"random"} | {"mode":"fixed","x":0–1,"y":0–1}',
    )
  return p
}

const POSITION_SCHEMA = {
  type: 'object',
  description:
    'Character position: {"mode":"ai"} (model decides), {"mode":"random"} or {"mode":"fixed","x":0.3,"y":0.5} (0–1, top-left origin)',
  properties: {
    mode: { type: 'string', enum: ['ai', 'random', 'fixed'] },
    x: { type: 'number' },
    y: { type: 'number' },
  },
  required: ['mode'],
}

const charHref = (projectId: number) => `/workspace/${projectId}`

const createCharacter = defineWriteTool({
  name: 'create_character',
  description:
    'Add a character slot to a project (a character that appears in every image of the project unless turned off per scene). Optionally link a parts-library character and set its default outfit, local-axis defaults, LoRAs, position and scene appearance. Returns the new characterId.',
  parameters: schema(
    {
      projectId: S.int('Project id'),
      name: S.str('Character name'),
      charPrompt: S.str('Character prompt'),
      charNegative: S.str('Character negative prompt'),
      appearance: { type: 'string', enum: ['all', 'selected'] },
      position: POSITION_SCHEMA,
      ...SLOT_PARTS_SCHEMA,
    },
    ['projectId', 'name'],
  ),
  grade: 'write',
  planKind: 'character',
  plan: async (o, ctx) => {
    const l = localeOf(ctx)
    const projectId = reqInt(o, 'projectId')
    const p = projectOrThrow(projectId)
    const name = reqName(o, 'name')
    const charPrompt = optText(o, 'charPrompt') ?? ''
    const charNegative = optText(o, 'charNegative') ?? ''
    if (
      o.appearance !== undefined &&
      o.appearance !== 'all' &&
      o.appearance !== 'selected'
    )
      throw new ToolError('"appearance" must be "all" or "selected"')
    const position = o.position === undefined ? undefined : positionArg(o.position)
    const parts = await slotPartsNext(o, undefined, projectId)
    const target = kindLabel(l, 'character', name)
    const after = { name, charPrompt, charNegative }
    return {
      display: {
        verb: 'create' as const,
        target,
        summary: `${kindLabel(l, 'project', p.name)}`,
        href: charHref(projectId),
      },
      entries: [
        ...diffEntries(l, {}, after),
        ...partsDiff(l, {}, parts.next, parts.lib),
      ],
      ...(parts.notes.length && { note: parts.notes.join(' ') }),
      run: async () => {
        const row = await characterWrites.createCharacter({
          projectId,
          name,
          charPrompt,
          charNegative,
          ...(position !== undefined && { position }),
        })
        if (o.appearance !== undefined)
          await characterWrites.updateCharacter({
            id: row.id,
            appearance: o.appearance as 'all' | 'selected',
          })
        await writeSlotParts(row.id, parts.next)
        return {
          llm: { ok: true, characterId: row.id, name },
          changes: [
            {
              targetType: 'character' as const,
              targetId: String(row.id),
              targetLabel: target,
              op: 'create' as const,
              before: null,
              after: characterSnapshot(row.id),
              undoable: true,
            },
          ],
          broadcast: [
            { type: 'character' as const, id: String(row.id), projectId },
          ],
        }
      },
    }
  },
})

const updateCharacter = defineWriteTool({
  name: 'update_character',
  description:
    "Change a project character's name, prompt, negative, scene appearance default ('all' = every scene, 'selected' = only scenes that turn it on), default position, and its parts: linked library character (null unlinks), default outfit (REPLACES the list; variable values of items already in it are kept unless changed; a list without a hair item keeps the current hair), hair (\"hair\": a hair item, or null to remove it), local-axis defaults (\"axes\", null = back to the axis default) and character LoRAs (REPLACES the list). Text REPLACES the current value.",
  parameters: schema(
    {
      characterId: S.int('Character id'),
      name: S.str('New name'),
      charPrompt: S.str('Full new character prompt'),
      charNegative: S.str('Full new character negative'),
      appearance: { type: 'string', enum: ['all', 'selected'] },
      position: POSITION_SCHEMA,
      ...SLOT_PARTS_SCHEMA,
    },
    ['characterId'],
  ),
  grade: 'write',
  planKind: 'character',
  plan: async (o, ctx) => {
    const l = localeOf(ctx)
    const id = reqInt(o, 'characterId')
    const c = characterOrThrow(id)
    const next: Record<string, Json> = {}
    const name = optName(o, 'name')
    if (name !== undefined) next.name = name
    for (const k of ['charPrompt', 'charNegative']) {
      const v = optText(o, k)
      if (v !== undefined) next[k] = v
    }
    if (o.appearance !== undefined) {
      if (o.appearance !== 'all' && o.appearance !== 'selected')
        throw new ToolError('"appearance" must be "all" or "selected"')
      next.appearance = o.appearance
    }
    if (o.position !== undefined) {
      const p = positionArg(o.position)
      next.position = !p || p.mode === 'ai' ? null : toJson(p)
    }
    const parts = await slotPartsNext(o, c, c.projectId)
    Object.assign(next, parts.next)
    if (Object.keys(next).length === 0) throw new ToolError('Nothing to change')
    const cur = characterSnapshot(id) ?? {}
    const keys = changedKeys(pick(cur, Object.keys(next)), next)
    const before = pick(cur, keys)
    const after = pick(next, keys)
    const partKeys = keys.filter((k) => k in parts.next)
    const textKeys = keys.filter((k) => !(k in parts.next))
    const target = kindLabel(l, 'character', c.name)
    return {
      display: {
        verb: 'update' as const,
        target,
        summary: keys.map((k) => fieldLabel(l, k)).join(', '),
        href: charHref(c.projectId),
      },
      entries: [
        ...diffEntries(l, pick(before, textKeys), pick(after, textKeys)),
        ...partsDiff(l, pick(before, partKeys), pick(after, partKeys), parts.lib),
      ],
      note:
        keys.length === 0
          ? tr(l, 'No change', '바뀌는 것 없음')
          : parts.notes.length
            ? parts.notes.join(' ')
            : undefined,
      run: async () => {
        const cleared = clearedOverrideOutfits(l, c, pick(after, partKeys))
        if (partKeys.length) await writeSlotParts(id, pick(after, partKeys))
        if (keys.length) {
          await characterWrites.updateCharacter({
            id,
            ...('name' in after && { name: String(after.name) }),
            ...('charPrompt' in after && {
              charPrompt: String(after.charPrompt),
            }),
            ...('charNegative' in after && {
              charNegative: String(after.charNegative),
            }),
            ...('appearance' in after && {
              appearance: after.appearance as 'all' | 'selected',
            }),
            ...('position' in after && {
              position: parsePositionSpec(after.position),
            }),
          })
        }
        return {
          llm: { ok: true, characterId: id, changed: keys },
          changes: keys.length
            ? [
                {
                  targetType: 'character' as const,
                  targetId: String(id),
                  targetLabel: changeLabel(
                    target,
                    keys.map((k) => fieldLabel(l, k)),
                  ),
                  op: 'update' as const,
                  before,
                  after,
                  undoable: true,
                },
                ...cleared,
              ]
            : [],
          broadcast: [
            {
              type: 'character' as const,
              id: String(id),
              projectId: c.projectId,
            },
          ],
        }
      },
    }
  },
})

const deleteCharacter = defineWriteTool({
  name: 'delete_character',
  description:
    'Delete a project character slot (its per-scene values go too). Can be undone.',
  parameters: schema({ characterId: S.int('Character id') }, ['characterId']),
  grade: 'delete',
  planKind: 'character',
  plan: (o, ctx) => {
    const l = localeOf(ctx)
    const id = reqInt(o, 'characterId')
    const c = characterOrThrow(id)
    const target = kindLabel(l, 'character', c.name)
    return Promise.resolve({
      display: {
        verb: 'delete' as const,
        target,
        summary: kindLabel(l, 'project', projectRow(c.projectId)?.name ?? ''),
      },
      entries: diffEntries(l, { name: c.name, charPrompt: c.charPrompt }, {}),
      run: async () => {
        const full = characterFull(id)
        await characterWrites.deleteCharacter(id)
        return {
          llm: { ok: true, deleted: id },
          changes: [
            {
              targetType: 'character' as const,
              targetId: String(id),
              targetLabel: target,
              op: 'delete' as const,
              before: full,
              after: null,
              undoable: true,
            },
          ],
          broadcast: [
            {
              type: 'character' as const,
              id: String(id),
              projectId: c.projectId,
            },
          ],
        }
      },
    })
  },
})

export const PROJECT_WRITE_TOOLS: Array<WriteTool> = [
  updateProject,
  updateProjectParameters,
  setProjectStyle,
  createCharacter,
  updateCharacter,
  deleteCharacter,
]

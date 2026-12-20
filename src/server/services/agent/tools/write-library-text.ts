/**
 * Write tools — prompt bundles (text / wildcard) and styles (Task 7). Writes
 * go through `services/writes/{bundles,styles}`; undo adapters live in
 * `../undo/library-text-adapters.ts`.
 */
import { asc, desc, eq, ne } from 'drizzle-orm'
import { db } from '../../../db'
import {
  imageBundles,
  imageStyles,
  promptBundles,
  styles,
} from '../../../db/schema'
import * as bundleWrites from '../../writes/bundles'
import * as styleWrites from '../../writes/styles'
import {
  bundleImageCount,
  bundleRow,
  bundleSnapshot,
  bundleTagNames,
  styleImageCount,
  styleRow,
  styleSnapshot,
  styleUsageSnapshot,
} from '../undo/library-text-adapters'
import {
  S,
  changeLabel,
  changedKeys,
  defineWriteTool,
  diffEntries,
  fieldLabel,
  flat,
  kindLabel,
  localeOf,
  objArg,
  optName,
  optText,
  pick,
  reqName,
  resolveRef,
  schema,
  strList,
  toJson,
  tr,
  unknownRef,
  writeError,
} from './write-helpers'
import { ToolError } from './types'
import type { Json, Locale, Obj } from './write-helpers'
import type { ChangeRecordInput, WriteTool } from './write-types'
import type { WildcardMode } from '@/lib/wildcard'
import type { LoraEntry } from '@/lib/loras'
import type { StyleEngine, StyleParams } from '@/lib/style-bundles'
import { parseLoras, sanitizeLoras } from '@/lib/loras'
import {
  parseStyleParams,
  samplerKeysFor,
  sanitizeStyleEngine,
  sanitizeStyleParams,
} from '@/lib/style-bundles'

const noChange = (l: Locale) => tr(l, 'No change', '바뀌는 것 없음')

// ─── bundles ────────────────────────────────────────────────────────────────

function bundleList() {
  return db
    .select({ id: promptBundles.id, name: promptBundles.name })
    .from(promptBundles)
    .where(ne(promptBundles.kind, 'style'))
    .orderBy(asc(promptBundles.name))
    .all()
}

/** `id` or `name` arg → bundle row. */
function bundleArg(o: Obj) {
  const ref = o.id ?? o.name
  if (ref === undefined) throw new ToolError('Pass the bundle "id" or "name"')
  const hit = resolveRef('bundle', ref, bundleList())
  const row = bundleRow(hit.id)
  if (!row) throw new ToolError('Bundle not found')
  return row
}

function assertFreeBundleName(name: string, exceptId?: number) {
  const dup = db
    .select({ id: promptBundles.id, name: promptBundles.name })
    .from(promptBundles)
    .all()
    .find((b) => b.name.toLowerCase() === name.toLowerCase())
  if (dup && dup.id !== exceptId)
    throw new ToolError(
      `A bundle named "${dup.name}" already exists — pick another name`,
    )
}

const bundleHref = (name: string) =>
  `/bundles?bundle=${encodeURIComponent(name)}`

/** Normalized tag list (trim + lowercase, unique, sorted like the snapshot). */
function tagsArg(o: Obj): Array<string> | undefined {
  const list = strList(o, 'tags')
  if (!list) return undefined
  return [
    ...new Set(list.map((t) => t.trim().toLowerCase()).filter(Boolean)),
  ].sort()
}

/** `thumbnailImageId`: an image linked to that bundle / style, null = none / automatic. */
function thumbArg(
  o: Obj,
  link: { kind: 'bundle' | 'style'; id: number },
): number | null | undefined {
  if (o.thumbnailImageId === undefined) return undefined
  if (o.thumbnailImageId === null) return null
  const id = Number(o.thumbnailImageId)
  const linked =
    link.kind === 'bundle'
      ? db
          .select({ id: imageBundles.imageId })
          .from(imageBundles)
          .where(eq(imageBundles.bundleId, link.id))
          .orderBy(desc(imageBundles.imageId))
          .all()
      : db
          .select({ id: imageStyles.imageId })
          .from(imageStyles)
          .where(eq(imageStyles.styleId, link.id))
          .orderBy(desc(imageStyles.imageId))
          .all()
  if (Number.isInteger(id) && linked.some((r) => r.id === id)) return id
  throw unknownRef(
    `image id (an image generated with this ${link.kind})`,
    o.thumbnailImageId,
    linked.slice(0, 11).map((r) => ({ id: r.id, name: `image #${r.id}` })),
  )
}

function modeArg(v: unknown): WildcardMode | undefined {
  if (v === undefined || v === null) return undefined
  if (v !== 'random' && v !== 'sequential')
    throw new ToolError('"wildcardMode" must be "random" or "sequential"')
  return v
}

const createBundle = defineWriteTool({
  name: 'create_bundle',
  description:
    'Create a prompt bundle: a reusable prompt snippet referenced as `@{bundle:name}` in any prompt. kind "text" (default) is inserted as is; kind "wildcard" = one option per non-empty line, one picked per image (wildcardMode random | sequential). Bundle names are unique. Optional description and tags (classification labels on the bundles page).',
  parameters: schema(
    {
      name: S.str('Bundle name (used in @{bundle:name})'),
      content: S.str('Bundle text (wildcard: one option per line)'),
      kind: { type: 'string', enum: ['text', 'wildcard'] },
      wildcardMode: { type: 'string', enum: ['random', 'sequential'] },
      description: S.str('Short description'),
      tags: S.strs('Bundle tags (lowercase labels)'),
    },
    ['name'],
  ),
  grade: 'write',
  planKind: 'bundle',
  plan: (o, ctx) => {
    const l = localeOf(ctx)
    const name = reqName(o, 'name')
    assertFreeBundleName(name)
    const content = optText(o, 'content') ?? ''
    const kind = o.kind === undefined ? 'text' : o.kind
    if (kind !== 'text' && kind !== 'wildcard')
      throw new ToolError('"kind" must be "text" or "wildcard"')
    const wildcardMode = modeArg(o.wildcardMode)
    const description = optText(o, 'description')
    const tags = tagsArg(o)
    const target = kindLabel(l, 'bundle', name)
    return Promise.resolve({
      display: {
        verb: 'create' as const,
        target,
        summary: kind,
        href: bundleHref(name),
      },
      entries: diffEntries(
        l,
        {},
        {
          content,
          kind,
          ...(description && { description }),
          ...(tags?.length && { tags }),
        },
      ),
      run: async () => {
        let row
        try {
          row = await bundleWrites.createBundle({
            name,
            content,
            kind,
            ...(wildcardMode && { wildcardMode }),
            ...(description && { description }),
          })
          if (tags?.length)
            await bundleWrites.setBundleTags({
              bundleId: row.id,
              tagNames: tags,
            })
        } catch (e) {
          throw writeError(e)
        }
        return {
          llm: { ok: true, bundleId: row.id, name: row.name },
          changes: [
            {
              targetType: 'bundle' as const,
              targetId: String(row.id),
              targetLabel: target,
              op: 'create' as const,
              before: null,
              after: bundleSnapshot(row.id),
              undoable: true,
            },
          ],
        }
      },
    })
  },
})

const updateBundle = defineWriteTool({
  name: 'update_bundle',
  description:
    'Change a prompt bundle (find it by "id" or "name"): newName, description, content (REPLACES the text), kind ("text" ↔ "wildcard": a wildcard picks one line per image), wildcardMode, tags (REPLACES the tag list), thumbnailImageId (an image generated with this bundle; null = none). Renaming does not update `@{bundle:…}` references in prompts.',
  parameters: schema({
    id: S.int('Bundle id'),
    name: S.str('Bundle name (to find it)'),
    newName: S.str('New name'),
    description: S.str('Description ("" clears it)'),
    content: S.str('Full new content'),
    kind: { type: 'string', enum: ['text', 'wildcard'] },
    wildcardMode: { type: 'string', enum: ['random', 'sequential'] },
    tags: S.strs('Full new tag list'),
    thumbnailImageId: {
      type: ['integer', 'null'],
      description:
        'Id of an image generated with this bundle, shown as the thumbnail; null = none',
    },
  }),
  grade: 'write',
  planKind: 'bundle',
  plan: (o, ctx) => {
    const l = localeOf(ctx)
    const b = bundleArg(o)
    const next: Record<string, Json> = {}
    const newName = optName(o, 'newName')
    if (newName !== undefined) {
      assertFreeBundleName(newName, b.id)
      next.name = newName
    }
    const content = optText(o, 'content')
    if (content !== undefined) next.content = content
    const mode = modeArg(o.wildcardMode)
    if (mode) next.wildcardMode = mode
    const description = optText(o, 'description')
    if (description !== undefined)
      next.description = description === '' ? null : description
    if (o.kind !== undefined) {
      if (o.kind !== 'text' && o.kind !== 'wildcard')
        throw new ToolError('"kind" must be "text" or "wildcard"')
      next.kind = o.kind
    }
    const tags = tagsArg(o)
    if (tags) next.tags = tags
    const thumb = thumbArg(o, { kind: 'bundle', id: b.id })
    if (thumb !== undefined) next.thumbnailImageId = thumb
    if (Object.keys(next).length === 0)
      throw new ToolError(
        'Nothing to change: pass newName, description, content, kind, wildcardMode, tags or thumbnailImageId',
      )
    const cur = bundleSnapshot(b.id) ?? {}
    const keys = changedKeys(pick(cur, Object.keys(next)), next)
    const before = pick(cur, keys)
    const after = pick(next, keys)
    const target = kindLabel(l, 'bundle', b.name)
    return Promise.resolve({
      display: {
        verb: 'update' as const,
        target,
        summary: keys.map((k) => fieldLabel(l, k)).join(', '),
        href: bundleHref(String(after.name ?? b.name)),
      },
      entries: diffEntries(l, before, after),
      note: keys.length ? undefined : noChange(l),
      run: async () => {
        if (keys.length) {
          await bundleWrites.updateBundle({
            id: b.id,
            ...('name' in after && { name: String(after.name) }),
            ...('content' in after && { content: String(after.content) }),
            ...('wildcardMode' in after && {
              wildcardMode: after.wildcardMode as WildcardMode,
            }),
            ...('description' in after && {
              description: (after.description ?? null) as unknown as string,
            }),
            ...('kind' in after && {
              kind: after.kind as 'text' | 'wildcard',
            }),
          })
          if ('tags' in after)
            await bundleWrites.setBundleTags({
              bundleId: b.id,
              tagNames: (after.tags ?? []) as Array<string>,
            })
          if ('thumbnailImageId' in after)
            await bundleWrites.setBundleThumbnail({
              bundleId: b.id,
              imageId: (after.thumbnailImageId ?? null) as number | null,
            })
        }
        return {
          llm: { ok: true, bundleId: b.id, changed: keys },
          changes: keys.length
            ? [
                {
                  targetType: 'bundle' as const,
                  targetId: String(b.id),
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
        }
      },
    })
  },
})

const deleteBundle = defineWriteTool({
  name: 'delete_bundle',
  description:
    'Delete a prompt bundle (by "id" or "name"). Prompts that reference it keep the `@{bundle:…}` text (it then resolves to nothing). Can be undone unless images are linked to it.',
  parameters: schema({ id: S.int('Bundle id'), name: S.str('Bundle name') }),
  grade: 'delete',
  planKind: 'bundle',
  plan: (o, ctx) => {
    const l = localeOf(ctx)
    const b = bundleArg(o)
    const images = bundleImageCount(b.id)
    const lossy = images > 0 || b.previewPath !== null
    const target = kindLabel(l, 'bundle', b.name)
    return Promise.resolve({
      display: { verb: 'delete' as const, target, summary: b.kind },
      entries: diffEntries(l, { content: b.content }, {}),
      irreversible: lossy,
      ...(lossy && {
        irreversibleReason:
          images > 0
            ? tr(
                l,
                `The link records of ${images} images go · can't be undone`,
                `연결된 이미지 기록 ${images}개가 사라져요 · 되돌릴 수 없음`,
              )
            : tr(
                l,
                "Its preview image is deleted · can't be undone",
                '미리보기 이미지가 지워져요 · 되돌릴 수 없음',
              ),
      }),
      run: async () => {
        const before = toJson({ row: b, tags: bundleTagNames(b.id) })
        await bundleWrites.deleteBundle(b.id)
        return {
          llm: { ok: true, deleted: b.id },
          changes: [
            {
              targetType: 'bundle' as const,
              targetId: String(b.id),
              targetLabel: target,
              op: 'delete' as const,
              before,
              after: null,
              undoable: !lossy,
            },
          ],
        }
      },
    })
  },
})

// ─── styles ─────────────────────────────────────────────────────────────────

function styleList() {
  return db
    .select({ id: styles.id, name: styles.name })
    .from(styles)
    .orderBy(asc(styles.sortOrder), asc(styles.id))
    .all()
}

function styleArg(o: Obj) {
  const ref = o.id ?? o.name
  if (ref === undefined) throw new ToolError('Pass the style "id" or "name"')
  const hit = resolveRef('style', ref, styleList())
  const row = styleRow(hit.id)
  if (!row) throw new ToolError('Style not found')
  return row
}

function assertFreeStyleName(name: string, exceptId?: number) {
  const dup = styleList().find(
    (s) => s.name.toLowerCase() === name.toLowerCase(),
  )
  if (dup && dup.id !== exceptId)
    throw new ToolError(
      `A style named "${dup.name}" already exists — pick another name`,
    )
}

const PARAM_KEYS = [
  'width',
  'height',
  'steps',
  'scale',
  'cfgRescale',
  'sampler',
  'scheduler',
  'comfySampler',
  'comfyScheduler',
] as const

/** Setting keys a style of this engine can hold */
function paramKeysFor(engine: StyleEngine): Array<string> {
  const other = samplerKeysFor(engine === 'comfyui' ? 'nai' : 'comfyui')
  return PARAM_KEYS.filter((k) => !(other as ReadonlyArray<string>).includes(k))
}

function checkParamKey(k: string, engine: StyleEngine) {
  if (paramKeysFor(engine).includes(k)) return
  if ((PARAM_KEYS as ReadonlyArray<string>).includes(k))
    throw new ToolError(
      engine === 'comfyui'
        ? `"${k}" is a NovelAI setting; a ComfyUI style uses comfySampler / comfyScheduler`
        : `"${k}" is a ComfyUI setting; a NovelAI style uses sampler / scheduler`,
    )
  throw new ToolError(
    `Unknown style setting "${k}". Allowed: ${paramKeysFor(engine).join(', ')}`,
  )
}

function paramsArg(
  v: Obj | undefined,
  engine: StyleEngine,
): StyleParams | undefined {
  if (!v) return undefined
  for (const k of Object.keys(v)) checkParamKey(k, engine)
  return sanitizeStyleParams(v)
}

function engineArg(o: Obj, required: boolean): StyleEngine | undefined {
  const v = o.engine
  if (v === undefined || v === null) {
    if (required)
      throw new ToolError(
        'Pass "engine": "nai" (NovelAI) or "comfyui" (ComfyUI)',
      )
    return undefined
  }
  if (v !== 'nai' && v !== 'comfyui')
    throw new ToolError('"engine" must be "nai" or "comfyui"')
  return v
}

function lorasArg(v: unknown): Array<LoraEntry> | undefined {
  if (v === undefined || v === null) return undefined
  if (!Array.isArray(v))
    throw new ToolError('"loras" must be an array of {name, strength}')
  return sanitizeLoras(
    v.map((x: unknown) =>
      x && typeof x === 'object' ? { triggers: [], ...(x as Obj) } : x,
    ),
  )
}

const styleHref = (id: number) => `/styles?style=${id}`

const PARAMS_SCHEMA = {
  type: 'object',
  description:
    'Style settings applied with the style: width, height, steps, scale (CFG), cfgRescale, and the sampler of the style\'s engine — sampler/scheduler for a NovelAI ("nai") style, comfySampler/comfyScheduler for a ComfyUI style (the other engine\'s keys are rejected)',
  properties: {
    width: { type: 'integer' },
    height: { type: 'integer' },
    steps: { type: 'integer' },
    scale: { type: 'number' },
    cfgRescale: { type: 'number' },
    sampler: {
      type: 'string',
      description:
        'NovelAI styles only. Sampler: k_euler_ancestral, k_euler, k_dpmpp_2s_ancestral, k_dpmpp_2m, k_dpmpp_sde, ddim_v3',
    },
    scheduler: {
      type: 'string',
      description:
        'NovelAI styles only. Scheduler: native, karras, exponential, polyexponential',
    },
    comfySampler: {
      type: 'string',
      description:
        'ComfyUI styles only. KSampler sampler_name, e.g. euler_ancestral, dpmpp_2m',
    },
    comfyScheduler: {
      type: 'string',
      description:
        'ComfyUI styles only. KSampler scheduler, e.g. normal, karras',
    },
  },
}

const LORAS_SCHEMA = {
  type: 'array',
  description:
    'LoRAs: [{name, strength}] — ComfyUI styles only (a NovelAI style has none)',
  items: {
    type: 'object',
    properties: { name: { type: 'string' }, strength: { type: 'number' } },
    required: ['name'],
  },
}

const createStyle = defineWriteTool({
  name: 'create_style',
  description:
    'Create a style (그림체): a prompt + negative + generation settings (+ LoRAs for ComfyUI) preset that projects, scenes and Quick Generate can pick (set_project_style / set_scene_style / quick_update style). A style belongs to ONE engine ("nai" = NovelAI or "comfyui" = ComfyUI) and only applies to generations of that engine — pick the engine of the project / Quick screen that will use it. Names are unique. Returns the new styleId.',
  parameters: schema(
    {
      name: S.str('Style name'),
      engine: {
        type: 'string',
        enum: ['nai', 'comfyui'],
        description:
          'Engine the style is for: "nai" (NovelAI) or "comfyui" (ComfyUI). Decides which sampler keys and whether LoRAs are allowed',
      },
      prompt: S.str('Style prompt (artist / medium / quality tags…)'),
      negative: S.str('Style negative prompt'),
      params: PARAMS_SCHEMA,
      loras: LORAS_SCHEMA,
    },
    ['name', 'engine'],
  ),
  grade: 'write',
  planKind: 'style',
  plan: (o, ctx) => {
    const l = localeOf(ctx)
    const name = reqName(o, 'name')
    assertFreeStyleName(name)
    const engine = engineArg(o, true)!
    const prompt = optText(o, 'prompt') ?? ''
    const negative = optText(o, 'negative') ?? ''
    const params = paramsArg(objArg(o, 'params'), engine) ?? {}
    const loras = lorasArg(o.loras) ?? []
    if (engine === 'nai' && loras.length > 0)
      throw new ToolError(
        'A NovelAI style has no LoRAs (LoRAs need engine "comfyui")',
      )
    const target = kindLabel(l, 'style', name)
    return Promise.resolve({
      display: { verb: 'create' as const, target, summary: '' },
      entries: diffEntries(
        l,
        {},
        {
          engine,
          prompt,
          negative,
          ...flat('params', params as Obj),
          ...(loras.length && { loras: toJson(loras) }),
        },
      ),
      run: async () => {
        let row
        try {
          row = await styleWrites.createStyle({
            name,
            engine,
            prompt,
            negative,
            params,
            loras,
          })
        } catch (e) {
          throw writeError(e, {
            DUPLICATE_STYLE_NAME: `A style named "${name}" already exists`,
          })
        }
        return {
          llm: { ok: true, styleId: row.id, name: row.name },
          changes: [
            {
              targetType: 'style' as const,
              targetId: String(row.id),
              targetLabel: target,
              op: 'create' as const,
              before: null,
              after: styleSnapshot(row.id),
              undoable: true,
            },
          ],
        }
      },
    })
  },
})

const updateStyle = defineWriteTool({
  name: 'update_style',
  description:
    'Change a style (find it by "id" or "name"): newName, engine (switching clears the other engine\'s sampler/scheduler and, to "nai", the LoRAs), prompt / negative (REPLACE the text), params {set, unset} (merged into the settings; only keys of the style\'s engine), loras (replaces the list; ComfyUI styles only), thumbnailImageId (a gallery image id; null = automatic).',
  parameters: schema({
    id: S.int('Style id'),
    name: S.str('Style name (to find it)'),
    newName: S.str('New name'),
    engine: {
      type: 'string',
      enum: ['nai', 'comfyui'],
      description: 'Switch the engine the style is for',
    },
    prompt: S.str('Full new prompt'),
    negative: S.str('Full new negative'),
    params: {
      type: 'object',
      properties: {
        set: PARAMS_SCHEMA,
        unset: S.strs('Setting keys to remove'),
      },
    },
    loras: LORAS_SCHEMA,
    thumbnailImageId: {
      type: ['integer', 'null'],
      description:
        'Id of an image generated with this style, shown as the thumbnail; null = automatic (uploaded preview / icon)',
    },
  }),
  grade: 'write',
  planKind: 'style',
  plan: (o, ctx) => {
    const l = localeOf(ctx)
    const s = styleArg(o)
    const next: Record<string, Json> = {}
    const newName = optName(o, 'newName')
    if (newName !== undefined) {
      assertFreeStyleName(newName, s.id)
      next.name = newName
    }
    for (const k of ['prompt', 'negative']) {
      const v = optText(o, k)
      if (v !== undefined) next[k] = v
    }
    const curEngine = sanitizeStyleEngine(s.engine)
    const engine = engineArg(o, false) ?? curEngine
    if (engine !== curEngine) {
      next.engine = engine
      // what the other engine can't use is cleared with the switch
      const curParams = parseStyleParams(s.params) as Obj
      for (const k of samplerKeysFor(curEngine))
        if (curParams[k] !== undefined) next[`params.${k}`] = null
      if (engine === 'nai' && parseLoras(s.loras).length > 0) next.loras = []
    }
    const p = objArg(o, 'params')
    if (p) {
      const set = paramsArg(objArg(p, 'set'), engine) ?? {}
      const unset = strList(p, 'unset') ?? []
      for (const k of unset)
        if (!(PARAM_KEYS as ReadonlyArray<string>).includes(k))
          throw new ToolError(`Unknown style setting "${k}"`)
      Object.assign(next, flat('params', set as Obj))
      for (const k of unset) next[`params.${k}`] = null
    }
    const loras = lorasArg(o.loras)
    if (loras) {
      if (engine === 'nai' && loras.length > 0)
        throw new ToolError(
          'A NovelAI style has no LoRAs (switch engine to "comfyui" first)',
        )
      next.loras = toJson(loras)
    }
    const thumb = thumbArg(o, { kind: 'style', id: s.id })
    if (thumb !== undefined) next.thumbnailImageId = thumb
    if (Object.keys(next).length === 0) throw new ToolError('Nothing to change')
    const cur = styleSnapshot(s.id) ?? {}
    const keys = changedKeys(pick(cur, Object.keys(next)), next)
    const before = pick(cur, keys)
    const after = pick(next, keys)
    const target = kindLabel(l, 'style', s.name)
    return Promise.resolve({
      display: {
        verb: 'update' as const,
        target,
        summary: keys.map((k) => fieldLabel(l, k)).join(', '),
        href: styleHref(s.id),
      },
      entries: diffEntries(l, before, after),
      note: keys.length ? undefined : noChange(l),
      run: async () => {
        if (keys.length) {
          const params: Record<string, unknown> = {
            ...parseStyleParams(styleRow(s.id)?.params),
          }
          let paramsTouched = false
          for (const k of keys) {
            if (!k.startsWith('params.')) continue
            paramsTouched = true
            const key = k.slice('params.'.length)
            if (after[k] === null) delete params[key]
            else params[key] = after[k]
          }
          await styleWrites.updateStyle({
            id: s.id,
            ...('engine' in after && {
              engine: sanitizeStyleEngine(after.engine),
            }),
            ...('name' in after && { name: String(after.name) }),
            ...('prompt' in after && { prompt: String(after.prompt) }),
            ...('negative' in after && { negative: String(after.negative) }),
            ...(paramsTouched && { params: params }),
            ...('loras' in after && { loras: lorasArg(after.loras) ?? [] }),
            ...('thumbnailImageId' in after && {
              thumbnailImageId: (after.thumbnailImageId ?? null) as
                | number
                | null,
            }),
          })
        }
        return {
          llm: { ok: true, styleId: s.id, changed: keys },
          changes: keys.length
            ? [
                {
                  targetType: 'style' as const,
                  targetId: String(s.id),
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
        }
      },
    })
  },
})

const deleteStyle = defineWriteTool({
  name: 'delete_style',
  description:
    'Delete a style (by "id" or "name"). It is removed from every project / scene choice. Can be undone (the choices come back) unless images were generated with it.',
  parameters: schema({ id: S.int('Style id'), name: S.str('Style name') }),
  grade: 'delete',
  planKind: 'style',
  plan: (o, ctx) => {
    const l = localeOf(ctx)
    const s = styleArg(o)
    const images = styleImageCount(s.id)
    const lossy = images > 0 || s.previewPath !== null
    const usage = styleUsageSnapshot(s.id)
    const target = kindLabel(l, 'style', s.name)
    return Promise.resolve({
      display: {
        verb: 'delete' as const,
        target,
        summary: tr(
          l,
          `used by ${usage.projects.length} projects, ${usage.scenes.length} scenes`,
          `프로젝트 ${usage.projects.length}개 · 씬 ${usage.scenes.length}개에서 사용`,
        ),
      },
      entries: diffEntries(l, { prompt: s.prompt, negative: s.negative }, {}),
      irreversible: lossy,
      ...(lossy && {
        irreversibleReason:
          images > 0
            ? tr(
                l,
                `The style records of ${images} images go · can't be undone`,
                `이미지 ${images}장의 그림체 기록이 사라져요 · 되돌릴 수 없음`,
              )
            : tr(
                l,
                "Its preview image is deleted · can't be undone",
                '미리보기 이미지가 지워져요 · 되돌릴 수 없음',
              ),
      }),
      run: async () => {
        const before = toJson({ row: s, usage })
        await styleWrites.deleteStyle({ id: s.id })
        const changes: Array<ChangeRecordInput> = [
          {
            targetType: 'style',
            targetId: String(s.id),
            targetLabel: target,
            op: 'delete',
            before,
            after: null,
            undoable: !lossy,
          },
        ]
        return {
          llm: {
            ok: true,
            deleted: s.id,
            removedFromProjects: usage.projects.map((p) => p.id),
            removedFromScenes: usage.scenes.map((x) => x.id),
          },
          changes,
          broadcast: [
            { type: 'style' as const, id: String(s.id) },
            ...usage.projects.map((p) => ({
              type: 'project' as const,
              id: String(p.id),
              projectId: p.id,
            })),
          ],
        }
      },
    })
  },
})

export const LIBRARY_TEXT_WRITE_TOOLS: Array<WriteTool> = [
  createBundle,
  updateBundle,
  deleteBundle,
  createStyle,
  updateStyle,
  deleteStyle,
]

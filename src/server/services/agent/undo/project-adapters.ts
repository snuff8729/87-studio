/**
 * Snapshots + undo adapters of project data (Task 6): project, character,
 * scene, override (`<sceneId>:<characterId>`) and reserve counts (browser
 * state, `<projectId>:<sceneId,…>[:default]`). Snapshots are FLAT objects
 * (`placeholders.expression`, `parameters.steps`, `axisValues.<axisId>`), so
 * a change record compares only the keys it touched. All writes go through
 * the shared write services (`services/writes/*`), like the tools.
 */
import { and, asc, count, eq, inArray } from 'drizzle-orm'
import { db } from '../../../db'
import {
  characterSceneOverrides,
  characters,
  generatedImages,
  libraryAxisValues,
  libraryCharacters,
  outfitItems,
  projectScenePacks,
  projectScenes,
  projects,
  styles,
} from '../../../db/schema'
import * as characterWrites from '../../writes/characters'
import * as packWrites from '../../writes/project-scene-packs'
import * as sceneWrites from '../../writes/project-scenes'
import * as projectWrites from '../../writes/projects'
import { requestClientAction } from '../client-channel'
import { lastLocale } from '../locale'
import {
  applyMap,
  flat,
  isObj,
  parseObj,
  toJson,
  tr,
  unflat,
} from '../tools/write-helpers'
import { registerUndoAdapter } from './registry'
import { liveHair } from './parts-adapters'
import type { Json, Obj } from '../tools/write-helpers'
import type { SceneHair } from '@/lib/hair'
import type { ScenePositionSpec } from '@/lib/character-positions'
import type { ReserveSnapshot } from '@/lib/agent/client-actions'
import type { StyleChoice } from '@/lib/styles'
import type { Appearance, PresenceSetting } from '@/lib/scene-characters'
import type { AxisValues, OutfitEntry } from '@/lib/character-parts'
import { parseSceneStyle, sanitizeStyleChoice } from '@/lib/styles'
import { parseAxisValues, parseOutfitEntries } from '@/lib/character-parts'
import { parsePositionSpec } from '@/lib/character-positions'
import { parseLoraOff, parseLoras } from '@/lib/loras'
import { parseSceneHair } from '@/lib/hair'

/** Scene hair with a hair item deleted since → follow (null). */
function liveSceneHair(h: SceneHair): SceneHair {
  return h === 'none' ? h : liveHair(h)
}

type Snap = Record<string, Json>

const locale = () => (lastLocale() === 'ko' ? 'ko' : 'en')

// ─── project ────────────────────────────────────────────────────────────────

export function projectRow(id: number) {
  return db.select().from(projects).where(eq(projects.id, id)).get()
}

export function projectSnapshot(id: number): Snap | null {
  const p = projectRow(id)
  if (!p) return null
  return {
    name: p.name,
    description: p.description ?? null,
    thumbnailImageId: p.thumbnailImageId ?? null,
    generalPrompt: p.generalPrompt ?? '',
    negativePrompt: p.negativePrompt ?? '',
    ...flat('parameters', parseObj(p.parameters)),
  }
}

export async function restoreProject(id: number, before: Obj): Promise<void> {
  const p = projectRow(id)
  if (!p) throw new Error('Project not found')
  const upd: Parameters<typeof projectWrites.updateProject>[0] = { id }
  if ('name' in before) upd.name = String(before.name ?? '')
  if ('description' in before)
    upd.description = (before.description ?? null) as unknown as string
  if ('thumbnailImageId' in before)
    upd.thumbnailImageId = (before.thumbnailImageId ?? null) as number | null
  if ('generalPrompt' in before)
    upd.generalPrompt = String(before.generalPrompt ?? '')
  if ('negativePrompt' in before)
    upd.negativePrompt = String(before.negativePrompt ?? '')
  const params = unflat('parameters', before)
  if (params) {
    upd.parameters = JSON.stringify(applyMap(parseObj(p.parameters), params))
  }
  await projectWrites.updateProject(upd)
}

registerUndoAdapter('project', {
  snapshot: (id) => Promise.resolve(projectSnapshot(Number(id))),
  restore: (id, before) => restoreProject(Number(id), before as Obj),
})

// ─── character ──────────────────────────────────────────────────────────────

export function characterRow(id: number) {
  return db.select().from(characters).where(eq(characters.id, id)).get()
}

/** Stored position → spec (`ai` = null, the stored default). */
export function positionOf(raw: string | null | undefined): Json {
  const p = parsePositionSpec(raw)
  return !p || p.mode === 'ai' ? null : toJson(p)
}

export function characterSnapshot(id: number): Snap | null {
  const c = characterRow(id)
  if (!c) return null
  return {
    name: c.name,
    charPrompt: c.charPrompt,
    charNegative: c.charNegative,
    appearance: c.appearance,
    position: positionOf(c.position),
    libraryCharacterId: c.libraryCharacterId ?? null,
    outfit: toJson(parseOutfitEntries(c.outfitItemIds)),
    ...flat('axisValues', parseAxisValues(c.axisValues)),
    loras: toJson(parseLoras(c.loras)),
  }
}

async function restoreCharacter(id: number, b: Obj): Promise<void> {
  const upd: Parameters<typeof characterWrites.updateCharacter>[0] = { id }
  if ('libraryCharacterId' in b)
    upd.libraryCharacterId = liveLibraryCharacter(
      typeof b.libraryCharacterId === 'number' ? b.libraryCharacterId : null,
    )
  if ('outfit' in b)
    upd.outfitItemIds = liveOutfit(
      parseOutfitEntries(JSON.stringify(b.outfit ?? [])),
    )
  const axes = unflat('axisValues', b)
  if (axes) {
    const cur = parseAxisValues(characterRow(id)?.axisValues)
    upd.axisValues = liveAxisValues(applyMap(cur, axes))
  }
  if ('loras' in b) upd.loras = parseLoras(JSON.stringify(b.loras ?? []))
  if ('name' in b) upd.name = String(b.name ?? '')
  if ('charPrompt' in b) upd.charPrompt = String(b.charPrompt ?? '')
  if ('charNegative' in b) upd.charNegative = String(b.charNegative ?? '')
  if ('appearance' in b) upd.appearance = b.appearance as Appearance
  if ('position' in b) upd.position = parsePositionSpec(b.position)
  // Never clear scene outfits on undo: they may be edits made after the agent
  // change (an outfit clear the agent caused is its own recorded row)
  await characterWrites.updateCharacter(upd, { keepOverrideOutfits: true })
}

type OverrideRow = typeof characterSceneOverrides.$inferSelect
type CharacterRow = typeof characters.$inferSelect

/** Everything a deleted character needs to come back (delete undo). */
export function characterFull(id: number): Snap | null {
  const c = characterRow(id)
  if (!c) return null
  const order = db
    .select({ id: characters.id })
    .from(characters)
    .where(eq(characters.projectId, c.projectId))
    .orderBy(asc(characters.slotIndex))
    .all()
    .map((r) => r.id)
  const overrides = db
    .select()
    .from(characterSceneOverrides)
    .where(eq(characterSceneOverrides.characterId, id))
    .all()
  return toJson({ row: c, order, overrides }) as Snap
}

// ─── stale references (recreate after a delete) ────────────────────────────
// A snapshot can name library rows deleted since; writing those ids back
// would fail half-way (FK) or point at nothing. They are dropped instead.

function liveLibraryCharacter(id: number | null | undefined): number | null {
  if (id == null) return null
  return db
    .select({ id: libraryCharacters.id })
    .from(libraryCharacters)
    .where(eq(libraryCharacters.id, id))
    .get()
    ? id
    : null
}

function liveOutfit(entries: Array<OutfitEntry>): Array<OutfitEntry> {
  if (entries.length === 0) return entries
  const ids = new Set(
    db
      .select({ id: outfitItems.id })
      .from(outfitItems)
      .where(
        inArray(
          outfitItems.id,
          entries.map((e) => e.id),
        ),
      )
      .all()
      .map((r) => r.id),
  )
  return entries.filter((e) => ids.has(e.id))
}

/** Keep only axis → value pairs whose value still exists on that axis. */
function liveAxisValues(values: AxisValues): AxisValues {
  const valueIds = Object.values(values)
  if (valueIds.length === 0) return values
  const alive = new Map(
    db
      .select({ id: libraryAxisValues.id, axisId: libraryAxisValues.axisId })
      .from(libraryAxisValues)
      .where(inArray(libraryAxisValues.id, valueIds))
      .all()
      .map((r) => [r.id, r.axisId]),
  )
  const out: AxisValues = {}
  for (const [axis, v] of Object.entries(values)) {
    if (alive.get(v) === Number(axis)) out[axis] = v
  }
  return out
}

/** A scene style without the styles deleted since (null = follow stays null). */
function liveSceneStyle(choice: StyleChoice | null): StyleChoice | null {
  if (!choice || choice.ids.length === 0) return choice
  const ids = new Set(
    db
      .select({ id: styles.id })
      .from(styles)
      .where(inArray(styles.id, choice.ids))
      .all()
      .map((r) => r.id),
  )
  return sanitizeStyleChoice({
    ...choice,
    ids: choice.ids.filter((i) => ids.has(i)),
  })
}

/**
 * Run the writes that fill a re-created row; on any failure the row is
 * deleted again (cascading its overrides), so a failed undo leaves nothing
 * behind and a retry can't make copies.
 */
async function fillOrRemove(
  fill: () => Promise<void>,
  remove: () => Promise<unknown>,
): Promise<void> {
  try {
    await fill()
  } catch (e) {
    try {
      await remove()
    } catch {
      /* the original error matters */
    }
    throw e
  }
}

/** Re-create the per-scene override rows of a character (or scene). */
async function restoreOverrides(
  rows: Array<OverrideRow>,
  ids: { sceneId?: number; characterId?: number },
): Promise<void> {
  for (const o of rows) {
    const projectSceneId = ids.sceneId ?? o.projectSceneId
    const characterId = ids.characterId ?? o.characterId
    if (!sceneRow(projectSceneId) || !characterRow(characterId)) continue
    await sceneWrites.upsertCharacterOverride({
      projectSceneId,
      characterId,
      placeholders: o.placeholders ?? '{}',
    })
    await sceneWrites.updateCharacterOverrideParts({
      sceneId: projectSceneId,
      characterId,
      axisValues: liveAxisValues(parseAxisValues(o.axisValues)),
      outfitItemIds:
        o.outfitItemIds === null
          ? null
          : liveOutfit(parseOutfitEntries(o.outfitItemIds)),
      hair: liveSceneHair(parseSceneHair(o.hair)),
    })
    if (o.position !== null) {
      await sceneWrites.setCharacterPositionOverride({
        projectSceneIds: [projectSceneId],
        characterId,
        position: parsePositionSpec(o.position, true),
      })
    }
    await sceneWrites.setCharacterPresence({
      sceneId: projectSceneId,
      characterId,
      presence: o.presence as PresenceSetting,
      ...(o.replacePrompt !== null && { replacePrompt: o.replacePrompt }),
      ...(o.replaceNegative !== null && {
        replaceNegative: o.replaceNegative,
      }),
    })
  }
}

async function recreateCharacter(before: Obj): Promise<string> {
  const { row, order, overrides } = before as unknown as {
    row: CharacterRow
    order: Array<number>
    overrides: Array<OverrideRow>
  }
  if (!projectRow(row.projectId)) throw new Error('Project not found')
  const created = await characterWrites.createCharacter({
    projectId: row.projectId,
    name: row.name,
    charPrompt: row.charPrompt,
    charNegative: row.charNegative,
    position: parsePositionSpec(row.position),
  })
  await fillOrRemove(
    async () => {
      await characterWrites.updateCharacter({
        id: created.id,
        appearance: row.appearance as Appearance,
        libraryCharacterId: liveLibraryCharacter(row.libraryCharacterId),
        outfitItemIds: liveOutfit(parseOutfitEntries(row.outfitItemIds)),
        axisValues: liveAxisValues(parseAxisValues(row.axisValues)),
        loras: parseLoras(row.loras),
      })
      await restoreOverrides(overrides, { characterId: created.id })
      // Back to the old slot
      const now = db
        .select({ id: characters.id })
        .from(characters)
        .where(eq(characters.projectId, row.projectId))
        .all()
        .map((r) => r.id)
      const wanted = order
        .map((id) => (id === row.id ? created.id : id))
        .filter((id) => now.includes(id))
      const ids = [...wanted, ...now.filter((id) => !wanted.includes(id))]
      await characterWrites.reorderCharacters({ ids })
    },
    () => characterWrites.deleteCharacter(created.id),
  )
  return String(created.id)
}

/** A created character is "in use" once a scene has values for it. */
export function characterInUse(id: number): string | null {
  const rows = db
    .select()
    .from(characterSceneOverrides)
    .where(eq(characterSceneOverrides.characterId, id))
    .all()
  const used = rows.some(
    (o) =>
      Object.keys(parseObj(o.placeholders)).length > 0 ||
      o.presence !== null ||
      o.position !== null ||
      o.outfitItemIds !== null ||
      o.hair !== null ||
      Object.keys(parseAxisValues(o.axisValues)).length > 0,
  )
  return used
    ? tr(locale(), 'scenes have values for it now', '이후에 씬 값이 생겨서')
    : null
}

registerUndoAdapter('character', {
  snapshot: (id) => Promise.resolve(characterSnapshot(Number(id))),
  restore: (id, before) => restoreCharacter(Number(id), before as Obj),
  remove: (id) => characterWrites.deleteCharacter(Number(id)).then(() => {}),
  recreate: (before) => recreateCharacter(before as Obj),
  inUse: (id) => Promise.resolve(characterInUse(Number(id))),
})

// ─── scene ──────────────────────────────────────────────────────────────────

export function sceneRow(id: number) {
  return db.select().from(projectScenes).where(eq(projectScenes.id, id)).get()
}

/** Scene + its project (via the pack). */
export function sceneInfo(id: number) {
  return db
    .select({
      scene: projectScenes,
      projectId: projectScenePacks.projectId,
      packName: projectScenePacks.name,
    })
    .from(projectScenes)
    .innerJoin(
      projectScenePacks,
      eq(projectScenes.projectScenePackId, projectScenePacks.id),
    )
    .where(eq(projectScenes.id, id))
    .get()
}

/** Scene snapshot without its order (a create record must not depend on the neighbours). */
export function sceneCreateSnapshot(id: number): Snap | null {
  const snap = sceneSnapshot(id)
  if (!snap) return null
  const { index: _index, ...rest } = snap
  return rest
}

export function sceneSnapshot(id: number): Snap | null {
  const s = sceneRow(id)
  if (!s) return null
  return {
    name: s.name,
    packId: s.projectScenePackId,
    index: sceneIndex(id),
    thumbnailImageId: s.thumbnailImageId ?? null,
    ...flat('placeholders', parseObj(s.placeholders)),
    ...flat('axisValues', parseAxisValues(s.axisValues)),
    style: toJson(parseSceneStyle(s.style)),
    loras: toJson(parseLoras(s.loras)),
    loraOff: parseLoraOff(s.loraOff),
  }
}

/** Position of a scene inside its pack (0-based). */
export function sceneIndex(id: number): number {
  const s = sceneRow(id)
  if (!s) return -1
  return db
    .select({ id: projectScenes.id })
    .from(projectScenes)
    .where(eq(projectScenes.projectScenePackId, s.projectScenePackId))
    .orderBy(asc(projectScenes.sortOrder), asc(projectScenes.id))
    .all()
    .findIndex((r) => r.id === id)
}

export async function moveToIndex(
  projectId: number,
  id: number,
  index: number,
) {
  for (let guard = 0; guard < 500; guard++) {
    const cur = sceneIndex(id)
    if (cur < 0 || cur === index) return
    const before = cur
    await packWrites.moveProjectScene({
      projectId,
      id,
      direction: cur > index ? 'up' : 'down',
    })
    if (sceneIndex(id) === before) return
  }
}

async function restoreScene(id: number, b: Obj): Promise<void> {
  const info = sceneInfo(id)
  if (!info) throw new Error('Scene not found')
  const { scene, projectId } = info
  if ('packId' in b && Number(b.packId) !== scene.projectScenePackId) {
    await packWrites.moveProjectScenes({
      projectId,
      sceneIds: [id],
      targetPackId: Number(b.packId),
    })
  }
  if ('name' in b && typeof b.name === 'string') {
    const cur = sceneRow(id)
    if (cur && cur.name !== b.name)
      await sceneWrites.renameProjectScene({ id, name: b.name })
  }
  if (typeof b.index === 'number') await moveToIndex(projectId, id, b.index)
  if ('thumbnailImageId' in b)
    await sceneWrites.updateProjectScene({
      id,
      thumbnailImageId: (b.thumbnailImageId ?? null) as number | null,
    })
  const ph = unflat('placeholders', b)
  if (ph) {
    const cur = parseObj(sceneRow(id)?.placeholders)
    await sceneWrites.bulkUpdatePlaceholders({
      updates: [
        { sceneId: id, placeholders: JSON.stringify(applyMap(cur, ph)) },
      ],
    })
  }
  const axes = unflat('axisValues', b)
  if (axes) {
    const cur = parseAxisValues(sceneRow(id)?.axisValues)
    await sceneWrites.updateSceneParts({
      sceneId: id,
      axisValues: applyMap(cur, axes),
    })
  }
  if ('loras' in b || 'loraOff' in b) {
    await sceneWrites.updateSceneLoras({
      sceneId: id,
      ...('loras' in b && { loras: parseLoras(JSON.stringify(b.loras ?? [])) }),
      ...('loraOff' in b && {
        loraOff: parseLoraOff(JSON.stringify(b.loraOff ?? [])),
      }),
    })
  }
  if ('style' in b) {
    await sceneWrites.updateSceneStyle({
      sceneId: id,
      style: (b.style ?? null) as StyleChoice | null,
    })
  }
}

export function sceneImageCount(id: number): number {
  return (
    db
      .select({ n: count() })
      .from(generatedImages)
      .where(eq(generatedImages.projectSceneId, id))
      .get()?.n ?? 0
  )
}

type SceneRow = typeof projectScenes.$inferSelect

/** Everything a deleted (image-less) scene needs to come back. */
export function sceneFull(id: number): Snap | null {
  const info = sceneInfo(id)
  if (!info) return null
  const overrides = db
    .select()
    .from(characterSceneOverrides)
    .where(eq(characterSceneOverrides.projectSceneId, id))
    .all()
  return toJson({
    row: info.scene,
    projectId: info.projectId,
    index: sceneIndex(id),
    overrides,
  }) as Snap
}

export async function recreateScene(before: Obj): Promise<string> {
  const { row, projectId, index, overrides } = before as unknown as {
    row: SceneRow
    projectId: number
    index: number
    overrides: Array<OverrideRow>
  }
  if (!projectRow(projectId)) throw new Error('Project not found')
  const packAlive = db
    .select({ id: projectScenePacks.id })
    .from(projectScenePacks)
    .where(
      and(
        eq(projectScenePacks.id, row.projectScenePackId),
        eq(projectScenePacks.projectId, projectId),
      ),
    )
    .get()
  const scene = await sceneWrites.addProjectScene({
    projectId,
    name: row.name,
    ...(packAlive && { packId: row.projectScenePackId }),
  })
  await fillOrRemove(
    async () => {
      await sceneWrites.bulkUpdatePlaceholders({
        updates: [
          { sceneId: scene.id, placeholders: row.placeholders ?? '{}' },
        ],
      })
      await sceneWrites.updateSceneParts({
        sceneId: scene.id,
        axisValues: liveAxisValues(parseAxisValues(row.axisValues)),
      })
      await sceneWrites.updateSceneLoras({
        sceneId: scene.id,
        loras: parseLoras(row.loras),
        loraOff: parseLoraOff(row.loraOff),
      })
      await sceneWrites.updateSceneStyle({
        sceneId: scene.id,
        style: liveSceneStyle(parseSceneStyle(row.style)),
      })
      await restoreOverrides(overrides, { sceneId: scene.id })
      if (packAlive && index >= 0) await moveToIndex(projectId, scene.id, index)
    },
    () =>
      sceneWrites.bulkDeleteProjectScenes({
        ids: [scene.id],
        deleteFiles: false,
      }),
  )
  return String(scene.id)
}

/** Per-character values of a scene, comparable (creation metadata `#overrides`). */
export function sceneOverridesDigest(id: number): Json {
  const rows = db
    .select()
    .from(characterSceneOverrides)
    .where(eq(characterSceneOverrides.projectSceneId, id))
    .all()
    .map((o) => ({
      characterId: o.characterId,
      placeholders: parseObj(o.placeholders),
      presence: o.presence,
      position: positionOf(o.position),
      replacePrompt: o.replacePrompt,
      replaceNegative: o.replaceNegative,
      axisValues: parseAxisValues(o.axisValues),
      outfitItemIds:
        o.outfitItemIds === null ? null : parseOutfitEntries(o.outfitItemIds),
      // Only when set, so digests recorded before hair existed still match
      ...(o.hair !== null && { hair: parseSceneHair(o.hair) }),
    }))
    // An empty row says nothing (e.g. created by opening the scene)
    .filter(
      (o) =>
        Object.keys(o.placeholders).length > 0 ||
        o.presence !== null ||
        o.position !== null ||
        o.replacePrompt !== null ||
        o.replaceNegative !== null ||
        Object.keys(o.axisValues).length > 0 ||
        o.outfitItemIds !== null ||
        'hair' in o,
    )
    .sort((a, b) => a.characterId - b.characterId)
  return toJson(rows)
}

/**
 * A scene the agent created can't be removed once it has images or values
 * the user added since: placeholders / axes not in the creation snapshot, or
 * per-character values different from those at creation (`#overrides`).
 */
export function sceneInUse(id: number, after?: Json | null): string | null {
  if (sceneImageCount(id) > 0)
    return tr(locale(), 'images were generated since', '이후에 이미지가 생겨서')
  const created = isObj(after) ? after : {}
  const now = sceneSnapshot(id) ?? {}
  const empty = (v: Json) =>
    v === null || v === '' || (Array.isArray(v) && v.length === 0)
  const added = Object.entries(now).some(
    ([k, v]) =>
      !k.startsWith('#') &&
      // the order follows other scenes; not a value of this one
      k !== 'index' &&
      !empty(v) &&
      (!(k in created) ||
        // LoRAs set since creation (a created scene's are recorded empty)
        ((k === 'loras' || k === 'loraOff') &&
          JSON.stringify(v) !== JSON.stringify(created[k]))),
  )
  const overridesNow = sceneOverridesDigest(id)
  const overridesThen = (created['#overrides'] ?? []) as Json
  if (added || JSON.stringify(overridesNow) !== JSON.stringify(overridesThen))
    return tr(
      locale(),
      'values were entered in it since',
      '이후에 값이 입력돼서',
    )
  return null
}

registerUndoAdapter('scene', {
  snapshot: (id) => Promise.resolve(sceneSnapshot(Number(id))),
  restore: (id, before) => restoreScene(Number(id), before as Obj),
  remove: (id) =>
    sceneWrites
      .bulkDeleteProjectScenes({ ids: [Number(id)], deleteFiles: false })
      .then(() => {}),
  recreate: (before) => recreateScene(before as Obj),
  inUse: (id, after) => Promise.resolve(sceneInUse(Number(id), after)),
})

// ─── override (scene × character) ───────────────────────────────────────────

export const overrideId = (sceneId: number, characterId: number) =>
  `${sceneId}:${characterId}`

function parseOverrideId(id: string): [number, number] {
  const [s, c] = id.split(':').map(Number)
  return [s, c]
}

export function overrideSnapshot(
  sceneId: number,
  characterId: number,
): Snap | null {
  if (!sceneRow(sceneId) || !characterRow(characterId)) return null
  const o = db
    .select()
    .from(characterSceneOverrides)
    .where(
      and(
        eq(characterSceneOverrides.projectSceneId, sceneId),
        eq(characterSceneOverrides.characterId, characterId),
      ),
    )
    .get()
  const pos = parsePositionSpec(o?.position, true)
  return {
    ...flat('placeholders', parseObj(o?.placeholders)),
    outfit:
      o?.outfitItemIds == null
        ? null
        : toJson(parseOutfitEntries(o.outfitItemIds)),
    // entry / 'none' = this scene's hair, null = follow
    hair: toJson(parseSceneHair(o?.hair ?? null)),
    ...flat('axisValues', parseAxisValues(o?.axisValues)),
    presence: o?.presence ?? null,
    replacePrompt: o?.replacePrompt ?? null,
    replaceNegative: o?.replaceNegative ?? null,
    position: pos && pos.mode !== 'inherit' ? toJson(pos) : null,
  }
}

async function restoreOverride(id: string, b: Obj): Promise<void> {
  const [sceneId, characterId] = parseOverrideId(id)
  const ph = unflat('placeholders', b)
  if (ph) {
    const o = db
      .select({ placeholders: characterSceneOverrides.placeholders })
      .from(characterSceneOverrides)
      .where(
        and(
          eq(characterSceneOverrides.projectSceneId, sceneId),
          eq(characterSceneOverrides.characterId, characterId),
        ),
      )
      .get()
    await sceneWrites.upsertCharacterOverride({
      projectSceneId: sceneId,
      characterId,
      placeholders: JSON.stringify(applyMap(parseObj(o?.placeholders), ph)),
    })
  }
  const presence: Parameters<typeof sceneWrites.setCharacterPresence>[0] = {
    sceneId,
    characterId,
  }
  if ('presence' in b) presence.presence = b.presence as PresenceSetting
  // stored null text: written back as null (the column is nullable)
  if ('replacePrompt' in b) presence.replacePrompt = b.replacePrompt as string
  if ('replaceNegative' in b)
    presence.replaceNegative = b.replaceNegative as string
  if (Object.keys(presence).length > 2)
    await sceneWrites.setCharacterPresence(presence)
  const axes = unflat('axisValues', b)
  if ('outfit' in b || 'hair' in b || axes) {
    const o = db
      .select({ axisValues: characterSceneOverrides.axisValues })
      .from(characterSceneOverrides)
      .where(
        and(
          eq(characterSceneOverrides.projectSceneId, sceneId),
          eq(characterSceneOverrides.characterId, characterId),
        ),
      )
      .get()
    await sceneWrites.updateCharacterOverrideParts({
      sceneId,
      characterId,
      ...(axes && {
        axisValues: liveAxisValues(
          applyMap(parseAxisValues(o?.axisValues), axes),
        ),
      }),
      ...('outfit' in b && {
        outfitItemIds: Array.isArray(b.outfit)
          ? liveOutfit(parseOutfitEntries(JSON.stringify(b.outfit)))
          : null,
      }),
      ...('hair' in b && { hair: liveSceneHair(parseSceneHair(b.hair)) }),
    })
  }
  if ('position' in b) {
    await sceneWrites.setCharacterPositionOverride({
      projectSceneIds: [sceneId],
      characterId,
      position: isObj(b.position)
        ? (b.position as unknown as ScenePositionSpec)
        : null,
    })
  }
}

registerUndoAdapter('override', {
  snapshot: (id) => Promise.resolve(overrideSnapshot(...parseOverrideId(id))),
  restore: (id, before) => restoreOverride(id, before as Obj),
})

// ─── reserve counts (browser state) ─────────────────────────────────────────

/** `<projectId>:<sceneId,…>[:default]` */
export function reserveTargetId(
  projectId: number,
  sceneIds: Array<string>,
  withDefault: boolean,
): string {
  return `${projectId}:${sceneIds.join(',')}${withDefault ? ':default' : ''}`
}

function parseReserveId(id: string) {
  const [p, ids, def] = id.split(':')
  return {
    projectId: Number(p),
    sceneIds: ids ? ids.split(',').map(Number) : [],
    withDefault: def === 'default',
  }
}

registerUndoAdapter('reserve', {
  async snapshot(id) {
    const { projectId, sceneIds, withDefault } = parseReserveId(id)
    const { after } = await requestClientAction({
      type: 'reserve.read',
      projectId,
      sceneIds,
    })
    const snap = (after ?? {}) as ReserveSnapshot
    return toJson({
      ...(snap.counts && { counts: snap.counts }),
      ...(withDefault && { defaultCount: snap.defaultCount }),
    })
  },
  async restore(id, before) {
    const { projectId } = parseReserveId(id)
    await requestClientAction({
      type: 'reserve.restore',
      projectId,
      value: (before ?? {}) as ReserveSnapshot,
    })
  },
})

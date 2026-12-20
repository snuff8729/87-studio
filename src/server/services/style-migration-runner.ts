/**
 * One-time migration of style bundles into styles (spec
 * `2026-12-20-styles-split-design.md` §3.8), run at server start (DB init,
 * before the queue is recovered). Done when the setting `styles_migrated`
 * exists. Everything happens in one transaction: on failure it rolls back,
 * logs and the app keeps running (it is tried again on the next start).
 *
 * Takes the Drizzle DB as an argument so it can be tested on a throwaway DB.
 */
import { asc, eq, inArray } from 'drizzle-orm'
import {
  characterSceneOverrides,
  characters,
  fragments,
  imageBundles,
  imageStyles,
  outfitItems,
  outfitPresets,
  projectScenePacks,
  projectScenes,
  projects,
  promptBundles,
  scenes,
  settings,
  styles,
} from '../db/schema'
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from '../data-fs'
import { createLogger } from './logger'
import type * as schema from '../db/schema'
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3'
import type { MigrationProject, MigrationRecord } from '@/lib/style-migration'
import { planStyleMigration } from '@/lib/style-migration'
import { paramsForEngine, parseStyleParams } from '@/lib/style-bundles'
import { inferStyleEngine } from '@/lib/styles'
import { parseLoras } from '@/lib/loras'

const log = createLogger('styleMigration')

export const STYLES_MIGRATED_KEY = 'styles_migrated'
export const STYLES_MIGRATION_RECORD_KEY = 'styles_migration_record'
export const STYLE_PREVIEW_DIR = 'data/style-previews'

export interface StyleMigrationSummary {
  styles: number
  projects: number
  scenes: number
  lostLoraRefs: number
  seen: boolean
}

type Db = BetterSQLite3Database<typeof schema>

export interface PreviewFiles {
  /** Copy `from` → `to` (logical paths); throws on failure */
  copy: (from: string, to: string) => void
  remove: (path: string) => void
}

const dataFiles: PreviewFiles = {
  copy: (from, to) => {
    mkdirSync(STYLE_PREVIEW_DIR, { recursive: true })
    writeFileSync(to, readFileSync(from))
  },
  remove: (path) => unlinkSync(path),
}

/** DBs known to be migrated (it never goes back) */
const migratedDbs = new WeakSet<object>()

/**
 * The migration has completed (`styles_migrated` set). Until then style
 * bundles stay usable as bundles (a failed migration must not hide them).
 */
export function isStyleMigrationDone(db: Db): boolean {
  if (migratedDbs.has(db)) return true
  try {
    const row = db
      .select({ key: settings.key })
      .from(settings)
      .where(eq(settings.key, STYLES_MIGRATED_KEY))
      .get()
    if (!row) return false
  } catch {
    return false
  }
  migratedDbs.add(db)
  return true
}

/** `name`, else `name (2)`, `name (3)`… — the first not in `taken`. */
export function freeStyleName(name: string, taken: Set<string>): string {
  if (!taken.has(name)) return name
  for (let n = 2; ; n++) {
    const candidate = `${name} (${n})`
    if (!taken.has(candidate)) return candidate
  }
}

function parseObject(json: string | null | undefined): Record<string, unknown> {
  try {
    const v = JSON.parse(json || '{}') as unknown
    return v && typeof v === 'object' && !Array.isArray(v)
      ? (v as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

/**
 * Run the migration when it has not run yet. Returns the summary when it ran
 * now, null when it had already run (or failed).
 */
export function runStyleMigration(
  db: Db,
  files: PreviewFiles = dataFiles,
): StyleMigrationSummary | null {
  let done: { key: string } | undefined
  try {
    done = db
      .select({ key: settings.key })
      .from(settings)
      .where(eq(settings.key, STYLES_MIGRATED_KEY))
      .get()
  } catch (error) {
    // e.g. migrations not applied yet
    log.error(
      'check',
      'Cannot read settings for the style migration',
      {},
      error,
    )
    return null
  }
  if (done) return null

  /** Old bundle preview files, removed after the commit */
  const oldPreviews: Array<string> = []
  let summary: StyleMigrationSummary
  try {
    summary = db.transaction((tx) => {
      const bundles = tx
        .select()
        .from(promptBundles)
        .orderBy(asc(promptBundles.name))
        .all()
      const styleBundles = bundles.filter((b) => b.kind === 'style')

      // 1) Style bundles → styles rows (same names; a name already taken by a
      // style made meanwhile gets " (2)"… — references keep the bundle name)
      const idByName = new Map<string, number>()
      const taken = new Set(
        tx
          .select({ name: styles.name })
          .from(styles)
          .all()
          .map((r) => r.name),
      )
      styleBundles.forEach((b, i) => {
        const name = freeStyleName(b.name, taken)
        taken.add(name)
        // an old style bundle with LoRAs was made for ComfyUI (rule of 0030)
        const params = parseStyleParams(b.styleParams)
        const engine = inferStyleEngine(params, parseLoras(b.loras).length)
        const row = tx
          .insert(styles)
          .values({
            name,
            prompt: b.content,
            negative: b.negative,
            params: b.styleParams
              ? JSON.stringify(paramsForEngine(params, engine))
              : null,
            loras: b.loras,
            engine,
            thumbnailImageId: b.thumbnailImageId,
            sortOrder: i,
          })
          .returning({ id: styles.id })
          .get()
        idByName.set(b.name, row.id)
        if (b.previewPath) {
          // Copied to its final place before `preview_path` is set (a rerun
          // after a rollback overwrites it); the old file goes after the commit
          const to = `${STYLE_PREVIEW_DIR}/${row.id}.webp`
          try {
            files.copy(b.previewPath, to)
            tx.update(styles)
              .set({ previewPath: to })
              .where(eq(styles.id, row.id))
              .run()
            oldPreviews.push(b.previewPath)
          } catch (error) {
            log.warn('preview', 'Failed to copy a style preview', {
              styleId: row.id,
              from: b.previewPath,
              error: error instanceof Error ? error.message : String(error),
            })
          }
        }
        // 2) Image links
        const links = tx
          .select({ imageId: imageBundles.imageId })
          .from(imageBundles)
          .where(eq(imageBundles.bundleId, b.id))
          .all()
        for (const l of links) {
          tx.insert(imageStyles)
            .values({ imageId: l.imageId, styleId: row.id })
            .onConflictDoNothing()
            .run()
        }
      })

      // 3) Plan over every project (scenes in display order) and template
      const projectRows = tx
        .select()
        .from(projects)
        .orderBy(asc(projects.id))
        .all()
      const input: Array<MigrationProject> = projectRows.map((p) => {
        const chars = tx
          .select()
          .from(characters)
          .where(eq(characters.projectId, p.id))
          .orderBy(asc(characters.slotIndex))
          .all()
        const sceneRows = tx
          .select({
            id: projectScenes.id,
            placeholders: projectScenes.placeholders,
          })
          .from(projectScenes)
          .innerJoin(
            projectScenePacks,
            eq(projectScenes.projectScenePackId, projectScenePacks.id),
          )
          .where(eq(projectScenePacks.projectId, p.id))
          .orderBy(
            asc(projectScenePacks.sortOrder),
            asc(projectScenePacks.id),
            asc(projectScenes.sortOrder),
            asc(projectScenes.id),
          )
          .all()
        const overrides =
          chars.length === 0
            ? []
            : tx
                .select()
                .from(characterSceneOverrides)
                .where(
                  inArray(
                    characterSceneOverrides.characterId,
                    chars.map((c) => c.id),
                  ),
                )
                .all()
        return {
          id: p.id,
          generalPrompt: p.generalPrompt ?? '',
          negativePrompt: p.negativePrompt ?? '',
          parameters: p.parameters ?? '{}',
          characters: chars.map((c) => ({
            id: c.id,
            charPrompt: c.charPrompt,
            charNegative: c.charNegative,
            outfitItemIds: c.outfitItemIds,
          })),
          scenes: sceneRows.map((s) => ({
            id: s.id,
            placeholders: s.placeholders ?? '{}',
          })),
          overrides: overrides.map((o) => ({
            id: o.id,
            projectSceneId: o.projectSceneId,
            characterId: o.characterId,
            placeholders: o.placeholders ?? '{}',
            replacePrompt: o.replacePrompt,
            replaceNegative: o.replaceNegative,
            outfitItemIds: o.outfitItemIds,
          })),
        }
      })
      const globalScenes = tx
        .select({ id: scenes.id, placeholders: scenes.placeholders })
        .from(scenes)
        .all()
        .map((s) => ({ id: s.id, placeholders: s.placeholders ?? '{}' }))

      const fragmentRows = tx
        .select({ id: fragments.id, text: fragments.text })
        .from(fragments)
        .all()
        .map((f) => ({ id: f.id, text: f.text ?? '' }))
      const itemRows = tx
        .select({ id: outfitItems.id, variables: outfitItems.variables })
        .from(outfitItems)
        .all()
        .map((i) => ({ id: i.id, variables: i.variables ?? '[]' }))
      const presetRows = tx
        .select({ id: outfitPresets.id, itemIds: outfitPresets.itemIds })
        .from(outfitPresets)
        .all()
        .map((r) => ({ id: r.id, itemIds: r.itemIds ?? '[]' }))

      const plan = planStyleMigration(
        {
          bundles,
          projects: input,
          globalScenes,
          fragments: fragmentRows,
          outfitItems: itemRows,
          outfitPresets: presetRows,
        },
        (name) => idByName.get(name)!,
      )

      // 4) Apply
      const now = new Date().toISOString()
      let changedProjects = 0
      let sceneStyles = 0
      for (const p of plan.projects) {
        const before = input.find((x) => x.id === p.id)!
        let changed = false
        const set: Partial<typeof projects.$inferInsert> = {}
        if (p.generalPrompt !== before.generalPrompt) {
          set.generalPrompt = p.generalPrompt
        }
        if (p.negativePrompt !== before.negativePrompt) {
          set.negativePrompt = p.negativePrompt
        }
        if (p.style.mode !== 'none') {
          set.parameters = JSON.stringify({
            ...parseObject(before.parameters),
            style: p.style,
          })
        }
        if (Object.keys(set).length > 0) {
          changed = true
          tx.update(projects)
            .set({ ...set, updatedAt: now })
            .where(eq(projects.id, p.id))
            .run()
        }
        for (const c of p.characters) {
          const b = before.characters.find((x) => x.id === c.id)!
          if (
            c.charPrompt === b.charPrompt &&
            c.charNegative === b.charNegative &&
            c.outfitItemIds === (b.outfitItemIds ?? null)
          )
            continue
          changed = true
          tx.update(characters)
            .set({
              charPrompt: c.charPrompt,
              charNegative: c.charNegative,
              ...(c.outfitItemIds !== null && {
                outfitItemIds: c.outfitItemIds,
              }),
              updatedAt: now,
            })
            .where(eq(characters.id, c.id))
            .run()
        }
        for (const s of p.scenes) {
          const b = before.scenes.find((x) => x.id === s.id)!
          if (s.placeholders === b.placeholders && s.style === null) continue
          changed = true
          if (s.style !== null) sceneStyles++
          tx.update(projectScenes)
            .set({
              placeholders: s.placeholders,
              ...(s.style !== null && { style: JSON.stringify(s.style) }),
              updatedAt: now,
            })
            .where(eq(projectScenes.id, s.id))
            .run()
        }
        for (const o of p.overrides) {
          const b = before.overrides?.find((x) => x.id === o.id)
          if (
            !b ||
            (o.placeholders === b.placeholders &&
              o.replacePrompt === b.replacePrompt &&
              o.replaceNegative === b.replaceNegative &&
              o.outfitItemIds === (b.outfitItemIds ?? null))
          )
            continue
          changed = true
          tx.update(characterSceneOverrides)
            .set({
              placeholders: o.placeholders,
              replacePrompt: o.replacePrompt,
              replaceNegative: o.replaceNegative,
              outfitItemIds: o.outfitItemIds,
            })
            .where(eq(characterSceneOverrides.id, o.id))
            .run()
        }
        for (const o of p.newOverrides) {
          changed = true
          tx.insert(characterSceneOverrides).values(o).run()
        }
        if (changed) changedProjects++
      }
      for (const s of plan.globalScenes) {
        const b = globalScenes.find((x) => x.id === s.id)!
        if (s.placeholders === b.placeholders) continue
        tx.update(scenes)
          .set({ placeholders: s.placeholders, updatedAt: now })
          .where(eq(scenes.id, s.id))
          .run()
      }
      for (const b of plan.bundles) {
        tx.update(promptBundles)
          .set({ content: b.content, updatedAt: now })
          .where(eq(promptBundles.id, b.id))
          .run()
      }
      for (const st of plan.styleTexts) {
        const id = idByName.get(st.name)
        if (id == null) continue
        tx.update(styles)
          .set({ prompt: st.prompt, negative: st.negative })
          .where(eq(styles.id, id))
          .run()
      }
      for (const f of plan.fragments) {
        tx.update(fragments)
          .set({ text: f.text, updatedAt: now })
          .where(eq(fragments.id, f.id))
          .run()
      }
      for (const it of plan.outfitItems) {
        tx.update(outfitItems)
          .set({ variables: it.variables, updatedAt: now })
          .where(eq(outfitItems.id, it.id))
          .run()
      }
      for (const pr of plan.outfitPresets) {
        tx.update(outfitPresets)
          .set({ itemIds: pr.itemIds, updatedAt: now })
          .where(eq(outfitPresets.id, pr.id))
          .run()
      }

      // 5) Style bundles go away (image_bundles / tag links cascade)
      if (styleBundles.length > 0) {
        tx.delete(promptBundles)
          .where(
            inArray(
              promptBundles.id,
              styleBundles.map((b) => b.id),
            ),
          )
          .run()
      }

      const result: StyleMigrationSummary = {
        styles: styleBundles.length,
        projects: changedProjects,
        scenes: sceneStyles,
        lostLoraRefs: plan.lostLoraRefs,
        // nothing to tell the user when there was nothing to move
        seen: styleBundles.length === 0,
      }
      tx.insert(settings)
        .values({
          key: STYLES_MIGRATION_RECORD_KEY,
          value: JSON.stringify(plan.record),
        })
        .onConflictDoUpdate({
          target: settings.key,
          set: { value: JSON.stringify(plan.record), updatedAt: now },
        })
        .run()
      tx.insert(settings)
        .values({ key: STYLES_MIGRATED_KEY, value: JSON.stringify(result) })
        .run()
      return result
    })
  } catch (error) {
    log.error('run', 'Style migration failed (rolled back)', {}, error)
    return null
  }

  migratedDbs.add(db)
  // Old preview files: only after the commit (a failure leaves an orphan)
  for (const from of oldPreviews) {
    try {
      files.remove(from)
    } catch {
      /* the old file stays as an orphan */
    }
  }

  log.info('done', 'Style bundles migrated to styles', { ...summary })
  if (summary.lostLoraRefs > 0) {
    log.warn('lostLoras', 'Style references with LoRAs became plain text', {
      count: summary.lostLoraRefs,
    })
  }
  return summary
}

/** Stored record (for the Quick Generate client migration); null before migration. */
export function readStyleMigrationRecord(db: Db): MigrationRecord | null {
  const row = db
    .select({ value: settings.value })
    .from(settings)
    .where(eq(settings.key, STYLES_MIGRATION_RECORD_KEY))
    .get()
  if (!row) return null
  try {
    return JSON.parse(row.value) as MigrationRecord
  } catch {
    return null
  }
}

export function readStyleMigrationSummary(
  db: Db,
): StyleMigrationSummary | null {
  const row = db
    .select({ value: settings.value })
    .from(settings)
    .where(eq(settings.key, STYLES_MIGRATED_KEY))
    .get()
  if (!row) return null
  try {
    return JSON.parse(row.value) as StyleMigrationSummary
  } catch {
    return null
  }
}

/**
 * Read tools for reference images, tag bookmarks and tournaments (the write
 * side is `write-misc.ts`).
 */
import { asc, desc, eq, sql } from 'drizzle-orm'
import { db } from '../../../db'
import {
  generatedImages,
  tagBookmarkImages,
  tagBookmarks,
  tournamentMatches,
} from '../../../db/schema'
import { referencesOf } from '../../writes/references'
import { bookmarkImagesOf, bookmarkTagNames } from '../../writes/tag-bookmarks'
import { sceneInfo } from '../undo/project-adapters'
import { thumbUrl } from './read-tools'
import { ToolError } from './types'
import { argsOf, optInt, resolveRef, schema } from './write-helpers'
import type { AgentTool, ToolOutput } from './types'
import type { JsonValue, ToolUi } from '@/lib/agent/types'

function out(data: unknown, ui: ToolUi): ToolOutput {
  return { llmText: JSON.stringify(data), ui }
}

function table(rows: Array<Record<string, unknown>>): ToolUi {
  const columns = rows.length ? Object.keys(rows[0]) : []
  return {
    type: 'table',
    columns,
    rows: rows.map((r) =>
      columns.map((c) => {
        const v = r[c]
        return (
          v === undefined
            ? null
            : typeof v === 'object' && v !== null
              ? JSON.stringify(v)
              : v
        ) as JsonValue
      }),
    ),
    truncated: false,
  }
}

const refUrl = (p: string | null) =>
  p ? `/api/references/${p.replace(/^data\/references\//, '')}` : null

/** Owner arg: `projectId` (omitted / null = Quick Generate). */
export function referenceOwnerArg(o: Record<string, unknown>): number | null {
  return o.projectId === undefined || o.projectId === null
    ? null
    : (optInt(o, 'projectId') ?? null)
}

const listReferences: AgentTool = {
  name: 'list_references',
  grade: 'read',
  description:
    'List the reference images of a project (or of Quick Generate when projectId is omitted): Vibe Transfer ("vibe": style / mood; strength, informationExtracted) and Precise Reference ("precise": character / style of the image; strength, fidelity, referenceMode). Each has an order within its type and can be turned off (enabled). Which type is used is chosen in Params (referenceMode of the project parameters).',
  parameters: schema({
    projectId: {
      type: ['integer', 'null'],
      description: 'Project id; omit for Quick Generate',
    },
  }),
  run: async (args) => {
    const projectId = referenceOwnerArg(argsOf(args))
    const rows = referencesOf(projectId)
    const order = new Map<string, number>()
    const data = rows.map((r) => {
      const n = order.get(r.type) ?? 0
      order.set(r.type, n + 1)
      return {
        id: r.id,
        type: r.type,
        order: n,
        enabled: r.enabled === 1,
        strength: r.strength,
        ...(r.type === 'vibe'
          ? {
              informationExtracted: r.informationExtracted,
              encoded: !!r.encodedVibePath,
            }
          : { fidelity: r.fidelity, referenceMode: r.referenceMode }),
        thumbnail: refUrl(r.thumbnailPath ?? r.filePath),
      }
    })
    return out(
      { owner: projectId ?? 'quick', references: data },
      table(data.map(({ thumbnail: _t, ...rest }) => rest)),
    )
  },
}

// ─── tag bookmarks ──────────────────────────────────────────────────────────

export function bookmarkList() {
  return db
    .select({ id: tagBookmarks.id, name: tagBookmarks.name })
    .from(tagBookmarks)
    .orderBy(asc(tagBookmarks.name))
    .all()
}

const listBookmarks: AgentTool = {
  name: 'list_bookmarks',
  grade: 'read',
  description:
    'List tag bookmarks (the /tags page: a Danbooru tag the user saved, with a memo, classification tags and reference images). Optional "search" (name contains) and "tag" (has this classification tag).',
  parameters: schema({
    search: { type: 'string', description: 'Name contains (case-insensitive)' },
    tag: { type: 'string', description: 'Classification tag' },
  }),
  run: async (args) => {
    const o = argsOf(args)
    const search =
      typeof o.search === 'string' ? o.search.trim().toLowerCase() : ''
    const tag = typeof o.tag === 'string' ? o.tag.trim().toLowerCase() : ''
    const counts = new Map(
      db
        .select({
          id: tagBookmarkImages.bookmarkId,
          n: sql<number>`count(*)`,
        })
        .from(tagBookmarkImages)
        .groupBy(tagBookmarkImages.bookmarkId)
        .all()
        .map((r) => [r.id, r.n]),
    )
    const rows = db
      .select()
      .from(tagBookmarks)
      .orderBy(asc(tagBookmarks.name))
      .all()
      .map((b) => ({
        id: b.id,
        name: b.name,
        memo: b.memo ? b.memo.slice(0, 200) : undefined,
        tags: bookmarkTagNames(b.id),
        images: counts.get(b.id) ?? 0,
      }))
      .filter(
        (b) =>
          (!search || b.name.toLowerCase().includes(search)) &&
          (!tag || b.tags.includes(tag)),
      )
    return out(rows, table(rows))
  },
}

const getBookmark: AgentTool = {
  name: 'get_bookmark',
  grade: 'read',
  description:
    'Read one tag bookmark by id or name: memo, classification tags, thumbnail and its images (bookmark image id, source gallery/upload, the gallery image id for gallery images).',
  parameters: schema({
    id: { type: 'integer', description: 'Bookmark id' },
    name: { type: 'string', description: 'Bookmark name (the tag)' },
  }),
  run: async (args) => {
    const o = argsOf(args)
    const ref = o.id ?? o.name
    if (ref === undefined)
      throw new ToolError('Pass the bookmark "id" or "name"')
    const hit = resolveRef('bookmark', ref, bookmarkList())
    const b = db
      .select()
      .from(tagBookmarks)
      .where(eq(tagBookmarks.id, hit.id))
      .get()
    if (!b) throw new ToolError('Bookmark not found')
    const data = {
      id: b.id,
      name: b.name,
      memo: b.memo ?? '',
      tags: bookmarkTagNames(b.id),
      thumbnailBookmarkImageId: b.thumbnailImageId ?? undefined,
      images: bookmarkImagesOf(b.id).map((i) => ({
        id: i.id,
        source: i.source,
        ...(i.galleryImageId != null && { galleryImageId: i.galleryImageId }),
      })),
    }
    return out(data, {
      type: 'kv',
      entries: [
        { key: 'name', value: data.name },
        { key: 'memo', value: data.memo },
        { key: 'tags', value: data.tags.join(', ') },
        { key: 'images', value: String(data.images.length) },
      ],
    })
  },
}

// ─── tournament ─────────────────────────────────────────────────────────────

const getTournament: AgentTool = {
  name: 'get_tournament',
  grade: 'read',
  description:
    'Tournament (이상형 월드컵) state of a project scene: every image of the scene with its wins / losses / win rate (best first), the number of matches and the latest matches. A match compares two images of the same scene: left wins, right wins, both_win or both_lose.',
  parameters: schema(
    { sceneId: { type: 'integer', description: 'Project scene id' } },
    ['sceneId'],
  ),
  run: async (args) => {
    const sceneId = optInt(argsOf(args), 'sceneId')
    if (sceneId === undefined) throw new ToolError('"sceneId" is required')
    const info = sceneInfo(sceneId)
    if (!info) throw new ToolError(`scene ${sceneId} not found`)
    const images = db
      .select({
        id: generatedImages.id,
        wins: generatedImages.tournamentWins,
        losses: generatedImages.tournamentLosses,
        thumbnailPath: generatedImages.thumbnailPath,
        filePath: generatedImages.filePath,
      })
      .from(generatedImages)
      .where(eq(generatedImages.projectSceneId, sceneId))
      .all()
      .map((r) => {
        const wins = r.wins ?? 0
        const losses = r.losses ?? 0
        const total = wins + losses
        return {
          id: r.id,
          wins,
          losses,
          winRate: total ? Math.round((wins / total) * 100) / 100 : null,
          thumbnail: thumbUrl(r.thumbnailPath, r.filePath),
        }
      })
      .sort(
        (a, b) =>
          (b.winRate ?? -1) - (a.winRate ?? -1) ||
          b.wins - a.wins ||
          a.id - b.id,
      )
    const matchCount =
      db
        .select({ n: sql<number>`count(*)` })
        .from(tournamentMatches)
        .where(eq(tournamentMatches.projectSceneId, sceneId))
        .get()?.n ?? 0
    const recent = db
      .select()
      .from(tournamentMatches)
      .where(eq(tournamentMatches.projectSceneId, sceneId))
      .orderBy(desc(tournamentMatches.id))
      .limit(10)
      .all()
      .map((m) => ({
        id: m.id,
        left: m.image1Id,
        right: m.image2Id,
        result: m.result,
      }))
    const data = {
      sceneId,
      scene: info.scene.name,
      projectId: info.projectId,
      matchCount,
      images: images.map(({ thumbnail: _t, ...rest }) => rest),
      recentMatches: recent,
    }
    return out(data, table(data.images))
  },
}

export const MISC_READ_TOOLS: Array<AgentTool> = [
  listReferences,
  listBookmarks,
  getBookmark,
  getTournament,
]

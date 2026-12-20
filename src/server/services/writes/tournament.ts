/**
 * Tournament (이상형 월드컵) writes shared by the server fns
 * (functions/tournament.ts) and the agent tools.
 */
import { desc, eq, sql } from 'drizzle-orm'
import { db } from '../../db'
import { generatedImages, tournamentMatches } from '../../db/schema'
import { createLogger } from '../logger'

const log = createLogger('fn.tournament')

export type MatchResult = 'left' | 'right' | 'both_win' | 'both_lose'
export const MATCH_RESULTS: ReadonlyArray<MatchResult> = [
  'left',
  'right',
  'both_win',
  'both_lose',
]

/** [image1 delta, image2 delta] as win (+1 wins) / lose (+1 losses). */
function outcome(result: string): ['win' | 'lose', 'win' | 'lose'] | null {
  switch (result) {
    case 'left':
      return ['win', 'lose']
    case 'right':
      return ['lose', 'win']
    case 'both_win':
      return ['win', 'win']
    case 'both_lose':
      return ['lose', 'lose']
    default:
      return null
  }
}

function bump(imageId: number, kind: 'win' | 'lose', by: 1 | -1) {
  const col =
    kind === 'win'
      ? generatedImages.tournamentWins
      : generatedImages.tournamentLosses
  const value = by > 0 ? sql`${col} + 1` : sql`max(0, ${col} - 1)`
  db.update(generatedImages)
    .set(
      kind === 'win' ? { tournamentWins: value } : { tournamentLosses: value },
    )
    .where(eq(generatedImages.id, imageId))
    .run()
}

/** Record one match and update both images' wins / losses. */
export async function recordMatch(data: {
  projectSceneId: number
  image1Id: number
  image2Id: number
  result: MatchResult
}) {
  const { projectSceneId, image1Id, image2Id, result } = data
  const o = outcome(result)
  if (!o) throw new Error('Invalid result')
  const match = db.transaction(() => {
    const row = db
      .insert(tournamentMatches)
      .values({ projectSceneId, image1Id, image2Id, result })
      .returning()
      .get()
    bump(image1Id, o[0], 1)
    bump(image2Id, o[1], 1)
    return row
  })
  log.info('recordMatch', 'Tournament match recorded', {
    projectSceneId,
    image1Id,
    image2Id,
    result,
  })
  return match
}

/** Remove one match and take its wins / losses back. */
export async function removeMatch(id: number) {
  const m = db
    .select()
    .from(tournamentMatches)
    .where(eq(tournamentMatches.id, id))
    .get()
  if (!m) return null
  const o = outcome(m.result)
  db.transaction(() => {
    if (o) {
      bump(m.image1Id, o[0], -1)
      bump(m.image2Id, o[1], -1)
    }
    db.delete(tournamentMatches).where(eq(tournamentMatches.id, id)).run()
  })
  log.info('undoMatch', 'Tournament match undone', {
    projectSceneId: m.projectSceneId,
    matchId: m.id,
    image1Id: m.image1Id,
    image2Id: m.image2Id,
    result: m.result,
  })
  return m
}

/** Undo the newest match of a scene. */
export async function undoLastMatch(projectSceneId: number) {
  const last = db
    .select()
    .from(tournamentMatches)
    .where(eq(tournamentMatches.projectSceneId, projectSceneId))
    .orderBy(desc(tournamentMatches.id))
    .limit(1)
    .get()
  if (!last) return { undone: null }
  await removeMatch(last.id)
  return { undone: last }
}

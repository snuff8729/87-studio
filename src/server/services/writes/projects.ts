/**
 * Project writes shared by the server fns (functions/projects.ts) and the agent tools.
 */
import { eq } from 'drizzle-orm'
import { db } from '../../db'
import { projects } from '../../db/schema'

export async function updateProject(data: {
  id: number
  name?: string
  description?: string
  generalPrompt?: string
  negativePrompt?: string
  parameters?: string
  thumbnailImageId?: number | null
}) {
  const { id, ...updates } = data
  db.update(projects)
    .set({ ...updates, updatedAt: new Date().toISOString() })
    .where(eq(projects.id, id))
    .run()
  return { success: true }
}

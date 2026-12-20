/** `query` tool: generic read-only SQL over the app database (spec §6.3). */
import { buildSchemaSummary } from './schema-summary'
import { SqlToolError, runReadOnlyQuery } from './sql-runner'
import { ToolError } from './types'
import type { AgentTool } from './types'

let description: string | null = null

function queryDescription(): string {
  if (description) return description
  description = [
    'Run ONE read-only SQLite query (SELECT or WITH only) on the 87 Studio database to look up anything the other read tools do not cover: counts, searches across projects, scenes, prompts, images, bundles, styles, character parts, queue jobs.',
    'Results are capped at 200 rows and 2000 chars per cell; select only the columns you need and use WHERE/LIMIT. JSON columns can be read with json_extract / json_each. The settings table is not readable. Times out after 2 s.',
    "To find images whose prompt contains a Danbooru tag as a whole token (ignoring weights, case and _ vs space), use prompt_has_tag(generated_images.metadata, 'tag') = 1.",
    '',
    'Schema (table(column type, →referenced table)):',
    buildSchemaSummary(),
  ].join('\n')
  return description
}

export const queryTool: AgentTool = {
  name: 'query',
  grade: 'read',
  get description() {
    return queryDescription()
  },
  parameters: {
    type: 'object',
    properties: {
      sql: { type: 'string', description: 'One SELECT / WITH statement' },
    },
    required: ['sql'],
    additionalProperties: false,
  },
  run: async (args) => {
    const sql =
      args &&
      typeof args === 'object' &&
      typeof (args as { sql?: unknown }).sql === 'string'
        ? (args as { sql: string }).sql
        : ''
    if (!sql.trim()) throw new ToolError('"sql" is required')
    try {
      const r = await runReadOnlyQuery(sql)
      return {
        llmText: JSON.stringify({
          columns: r.columns,
          rows: r.rows,
          ...(r.truncated && {
            truncated: true,
            note: 'More rows exist; narrow the query',
          }),
        }),
        ui: {
          type: 'table',
          sql,
          columns: r.columns,
          rows: r.rows,
          truncated: r.truncated,
        },
      }
    } catch (e) {
      if (e instanceof SqlToolError) {
        throw new ToolError(`${e.reason}: ${e.message}`)
      }
      throw e
    }
  },
}

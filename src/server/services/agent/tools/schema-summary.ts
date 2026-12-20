/**
 * Schema summary for the `query` tool description, generated from the Drizzle
 * schema so it never drifts. `settings` is left out (never readable).
 */
import { SQLiteTable, getTableConfig } from 'drizzle-orm/sqlite-core'
import * as schema from '../../../db/schema'

const HIDDEN = new Set(['settings'])

/** One-line notes for JSON columns (by column name). */
const JSON_NOTES: Record<string, string> = {
  parameters:
    'parameters: JSON generation params {model, steps, scale(cfg), cfgRescale, sampler, scheduler, width, height, seed?, loras?, style?: {mode:none|single|multi, ids:[styleId], pick}, engine?}',
  placeholders:
    'placeholders: JSON {slotName: text} values for @{slot:name} in the general prompt (project_scenes) or the character prompt (character_scene_overrides)',
  conditions:
    'conditions: JSON {axisId: [allowedValueId]} (library_axes / library_axis_values); {} = always',
  loras:
    'loras: JSON [{name, strength, triggers:[text]}] (ComfyUI engine only)',
  metadata:
    'metadata (generated_images): JSON {prompts:{generalPrompt, negativePrompt, characterPrompts:[{name, prompt, negative}]}, parameters:{…, seed}, style?, wildcards?, loras?}',
  resolved_prompts:
    'resolved_prompts (generation_jobs): JSON composed prompts of a job {generalPrompt, negativePrompt, characterPrompts:[…]}',
  axis_values: 'axis_values: JSON {axisId: valueId}',
  outfit_item_ids:
    'outfit_item_ids / item_ids: JSON [{id: outfitItemId, vars?: {name: value}}] (legacy: [id]); NULL in overrides = slot default',
}

export function buildSchemaSummary(): string {
  const lines: Array<string> = []
  const notes = new Set<string>()
  for (const value of Object.values(schema)) {
    if (!(value instanceof SQLiteTable)) continue
    const cfg = getTableConfig(value)
    if (HIDDEN.has(cfg.name)) continue
    const cols = cfg.columns.map((c) => {
      const type = c.getSQLType().toLowerCase()
      const fk = cfg.foreignKeys.find((f) =>
        f.reference().columns.some((rc) => rc.name === c.name),
      )
      let ref = ''
      if (fk) {
        const r = fk.reference()
        ref = ` →${getTableConfig(r.foreignTable).name}`
      }
      if (JSON_NOTES[c.name]) notes.add(JSON_NOTES[c.name])
      return `${c.name} ${type}${c.primary ? ' pk' : ''}${ref}`
    })
    lines.push(`${cfg.name}(${cols.join(', ')})`)
  }
  return [
    ...lines,
    '',
    'JSON columns:',
    ...[...notes].map((n) => `- ${n}`),
  ].join('\n')
}

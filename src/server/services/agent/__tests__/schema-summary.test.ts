import { describe, expect, it } from 'vitest'
import { buildSchemaSummary } from '../tools/schema-summary'

describe('buildSchemaSummary', () => {
  it('lists tables except settings', () => {
    const s = buildSchemaSummary()
    expect(s).toContain('project_scenes(')
    expect(s).toContain('generated_images(')
    expect(s).not.toContain('settings(')
    expect(s).toContain('placeholders')
  })
})

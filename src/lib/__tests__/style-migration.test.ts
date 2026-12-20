import { describe, expect, it } from 'vitest'
import { migrateQuickState, planStyleMigration } from '../style-migration'
import type {
  MigrationBundle,
  MigrationInput,
  MigrationProject,
} from '../style-migration'

let nextId = 1
function bundle(
  name: string,
  kind: string,
  content: string,
  extra: Partial<MigrationBundle> = {},
): MigrationBundle {
  return {
    id: nextId++,
    name,
    kind,
    content,
    negative: '',
    styleParams: null,
    loras: '[]',
    wildcardMode: 'random',
    thumbnailImageId: null,
    previewPath: null,
    ...extra,
  }
}

const IDS: Record<string, number> = { 수채화: 101, 유화: 102, 연필: 103 }
const styleIdFor = (name: string) => IDS[name]

const STYLES = [
  bundle('수채화', 'style', 'watercolor'),
  bundle('유화', 'style', 'oil painting'),
]

function project(p: Partial<MigrationProject>): MigrationProject {
  return {
    id: 1,
    generalPrompt: '',
    negativePrompt: '',
    parameters: '{}',
    characters: [],
    scenes: [],
    ...p,
  }
}

const scene = (id: number, values: Record<string, string> = {}) => ({
  id,
  placeholders: JSON.stringify(values),
})

function plan(input: Partial<MigrationInput>) {
  return planStyleMigration(
    { bundles: STYLES, projects: [], globalScenes: [], ...input },
    styleIdFor,
  )
}

describe('planStyleMigration', () => {
  it('static style in the general prompt → project single, ref removed', () => {
    const r = plan({
      projects: [
        project({
          generalPrompt: '@{bundle:수채화}, 1girl',
          scenes: [scene(1), scene(2)],
        }),
      ],
    })
    const p = r.projects[0]
    expect(p.style).toEqual({ mode: 'single', ids: [101], pick: 'random' })
    expect(p.generalPrompt).toBe('1girl')
    expect(p.scenes.map((s) => s.style)).toEqual([null, null])
    expect(r.record.styles['수채화']).toEqual({
      styleId: 101,
      prompt: 'watercolor',
    })
  })

  it('different styles per scene via slot values → majority + scene values', () => {
    const r = plan({
      projects: [
        project({
          generalPrompt: '1girl, @{slot:look}',
          scenes: [
            scene(1, { look: '@{bundle:수채화}' }),
            scene(2, { look: '@{bundle:유화}' }),
            scene(3, { look: '@{bundle:수채화}' }),
          ],
        }),
      ],
    })
    const p = r.projects[0]
    expect(p.style).toEqual({ mode: 'single', ids: [101], pick: 'random' })
    expect(p.generalPrompt).toBe('1girl, @{slot:look}')
    expect(p.scenes.map((s) => s.style)).toEqual([
      null,
      { mode: 'single', ids: [102], pick: 'random' },
      null,
    ])
    for (const s of p.scenes) expect(JSON.parse(s.placeholders).look).toBe('')
  })

  it('ties pick the first scene; scenes without a style keep none', () => {
    const r = plan({
      projects: [
        project({
          generalPrompt: '@{slot:look}, 1girl',
          scenes: [
            scene(1, { look: 'plain' }),
            scene(2, { look: '@{bundle:유화}, smile' }),
          ],
        }),
      ],
    })
    const p = r.projects[0]
    expect(p.style.mode).toBe('none')
    expect(p.scenes[1].style).toEqual({
      mode: 'single',
      ids: [102],
      pick: 'random',
    })
    expect(JSON.parse(p.scenes[1].placeholders).look).toBe('smile')
    expect(p.scenes[0].placeholders).toBe(JSON.stringify({ look: 'plain' }))
  })

  it('style wildcard before a static style wins (multi, pick = mode)', () => {
    const wc = bundle('wc', 'wildcard', '@{bundle:수채화}\n@{bundle:유화}', {
      wildcardMode: 'sequential',
    })
    const r = plan({
      bundles: [...STYLES, wc],
      projects: [
        project({
          generalPrompt: '@{bundle:wc}, @{bundle:유화}',
          scenes: [scene(1)],
        }),
      ],
    })
    const p = r.projects[0]
    expect(p.style).toEqual({
      mode: 'multi',
      ids: [101, 102],
      pick: 'sequential',
    })
    expect(p.generalPrompt).toBe('oil painting')
    expect(r.record.wildcards.wc).toEqual({
      allStyle: true,
      ids: [101, 102],
      mode: 'sequential',
    })
    // The wildcard's own lines become text (non-adopted uses keep working)
    expect(r.bundles).toEqual([
      { id: wc.id, content: 'watercolor\noil painting' },
    ])
  })

  it('usage-site mode override and fixed style option', () => {
    const wc = bundle('wc', 'wildcard', '@{bundle:수채화}\n@{bundle:유화}')
    const r = plan({
      bundles: [...STYLES, wc],
      projects: [
        project({ id: 1, generalPrompt: '@{bundle:wc:seq}, 1girl' }),
        project({ id: 2, generalPrompt: '1girl, @{bundle:wc:유화}' }),
      ],
    })
    expect(r.projects[0].style).toEqual({
      mode: 'multi',
      ids: [101, 102],
      pick: 'sequential',
    })
    expect(r.projects[0].generalPrompt).toBe('1girl')
    expect(r.projects[1].style).toEqual({
      mode: 'single',
      ids: [102],
      pick: 'random',
    })
    expect(r.projects[1].generalPrompt).toBe('1girl')
  })

  it('character prompts, negatives and mixed wildcard lines become text', () => {
    const mixed = bundle('mix', 'wildcard', '@{bundle:수채화}, smile\nfrown')
    const text = bundle('txt', 'text', 'best, @{bundle:유화}')
    const r = plan({
      bundles: [...STYLES, mixed, text],
      projects: [
        project({
          generalPrompt: '1girl',
          negativePrompt: 'bad, @{bundle:유화}',
          characters: [
            { id: 5, charPrompt: '@{bundle:수채화}, boy', charNegative: '' },
          ],
        }),
      ],
      globalScenes: [
        { id: 9, placeholders: JSON.stringify({ a: '@{bundle:유화}' }) },
      ],
    })
    const p = r.projects[0]
    expect(p.style.mode).toBe('none')
    expect(p.negativePrompt).toBe('bad, oil painting')
    expect(p.characters[0].charPrompt).toBe('watercolor, boy')
    expect(r.record.wildcards.mix).toEqual({ allStyle: false })
    expect(r.bundles).toEqual([
      { id: mixed.id, content: 'watercolor, smile\nfrown' },
      { id: text.id, content: 'best, oil painting' },
    ])
    expect(JSON.parse(r.globalScenes[0].placeholders).a).toBe('oil painting')
  })

  it('counts LoRA styles turned into text', () => {
    const lora = bundle('연필', 'style', 'pencil', {
      loras: JSON.stringify([
        { name: 'x.safetensors', strength: 1, triggers: [] },
      ]),
    })
    const r = plan({
      bundles: [...STYLES, lora],
      projects: [
        project({
          generalPrompt: '@{bundle:수채화}, @{bundle:연필}',
          characters: [
            { id: 1, charPrompt: '@{bundle:연필}', charNegative: '' },
          ],
        }),
      ],
    })
    expect(r.projects[0].generalPrompt).toBe('pencil')
    expect(r.lostLoraRefs).toBe(2)
  })

  it('projects without style references are unchanged', () => {
    const scenes = [scene(1, { a: 'smile' })]
    const r = plan({
      projects: [
        project({
          generalPrompt: '1girl, @{slot:a}',
          negativePrompt: 'bad',
          characters: [{ id: 1, charPrompt: 'boy', charNegative: 'x' }],
          scenes,
        }),
      ],
    })
    const p = r.projects[0]
    expect(p.style.mode).toBe('none')
    expect(p.generalPrompt).toBe('1girl, @{slot:a}')
    expect(p.negativePrompt).toBe('bad')
    expect(p.characters[0]).toEqual({
      id: 1,
      charPrompt: 'boy',
      charNegative: 'x',
      outfitItemIds: null,
    })
    expect(p.scenes).toEqual([
      { id: 1, placeholders: scenes[0].placeholders, style: null },
    ])
    expect(r.bundles).toEqual([])
    expect(r.lostLoraRefs).toBe(0)
  })
})

describe('planStyleMigration: every scene keeps its style texts', () => {
  const repro = (extra: Partial<MigrationProject> = {}) =>
    plan({
      projects: [
        project({
          generalPrompt: '@{slot:pose}, @{bundle:수채화}, 1girl',
          scenes: [
            scene(1, { pose: '@{bundle:유화}, sit' }),
            scene(2, { pose: 'stand' }),
            scene(3, { pose: 'run' }),
          ],
          ...extra,
        }),
      ],
    })

  it('a scene that adopted a slot style gets the removed general style as text', () => {
    const p = repro().projects[0]
    expect(p.style).toEqual({ mode: 'single', ids: [101], pick: 'random' })
    expect(p.generalPrompt).toBe('@{slot:pose}, 1girl')
    expect(p.scenes[0].style).toEqual({
      mode: 'single',
      ids: [102],
      pick: 'random',
    })
    // A: style oil + "watercolor, sit, 1girl" (watercolor kept as text)
    expect(JSON.parse(p.scenes[0].placeholders)).toEqual({
      pose: 'watercolor, sit',
    })
    expect(p.scenes[1].placeholders).toBe(JSON.stringify({ pose: 'stand' }))
    expect(p.scenes[2].placeholders).toBe(JSON.stringify({ pose: 'run' }))
  })

  it('an all-style wildcard removed from the general prompt stays a reference there', () => {
    const wc = bundle('wc', 'wildcard', '@{bundle:수채화}\n@{bundle:유화}')
    const r = plan({
      bundles: [...STYLES, wc],
      projects: [
        project({
          generalPrompt: '@{slot:pose}, @{bundle:wc}, 1girl',
          scenes: [
            scene(1, { pose: '@{bundle:유화}' }),
            scene(2, { pose: 'stand' }),
            scene(3, { pose: 'run' }),
          ],
        }),
      ],
    })
    const p = r.projects[0]
    expect(p.style.mode).toBe('multi')
    expect(p.generalPrompt).toBe('@{slot:pose}, 1girl')
    expect(JSON.parse(p.scenes[0].placeholders)).toEqual({
      pose: '@{bundle:wc}',
    })
  })

  it('characters using the adopted slot keep the original text', () => {
    const r = repro({
      characters: [
        { id: 5, charPrompt: '@{slot:pose}, boy', charNegative: '' },
        { id: 6, charPrompt: '@{slot:pose}', charNegative: '' },
        { id: 7, charPrompt: 'girl', charNegative: '' },
        { id: 8, charPrompt: '@{slot:pose}', charNegative: '' },
      ],
      overrides: [
        {
          id: 40,
          projectSceneId: 1,
          characterId: 6,
          placeholders: JSON.stringify({ pose: 'own pose' }),
          replacePrompt: null,
          replaceNegative: null,
        },
        {
          id: 41,
          projectSceneId: 1,
          characterId: 8,
          placeholders: JSON.stringify({ pose: '', other: 'x' }),
          replacePrompt: null,
          replaceNegative: null,
        },
      ],
    })
    const p = r.projects[0]
    expect(p.newOverrides).toEqual([
      {
        projectSceneId: 1,
        characterId: 5,
        placeholders: JSON.stringify({ pose: 'oil painting, sit' }),
      },
    ])
    expect(p.overrides.find((o) => o.id === 40)!.placeholders).toBe(
      JSON.stringify({ pose: 'own pose' }),
    )
    expect(
      JSON.parse(p.overrides.find((o) => o.id === 41)!.placeholders),
    ).toEqual({ pose: 'oil painting, sit', other: 'x' })
  })

  it('slot-only styles: characters using the slot keep the style text', () => {
    const r = plan({
      projects: [
        project({
          generalPrompt: '1girl, @{slot:look}',
          characters: [
            { id: 5, charPrompt: 'boy, @{slot:look}', charNegative: '' },
          ],
          scenes: [
            scene(1, { look: '@{bundle:수채화}' }),
            scene(2, { look: '@{bundle:유화}' }),
          ],
        }),
      ],
    })
    expect(r.projects[0].newOverrides).toEqual([
      {
        projectSceneId: 1,
        characterId: 5,
        placeholders: JSON.stringify({ look: 'watercolor' }),
      },
      {
        projectSceneId: 2,
        characterId: 5,
        placeholders: JSON.stringify({ look: 'oil painting' }),
      },
    ])
  })
})

describe('planStyleMigration: library and other texts', () => {
  it('fragments, outfit variables, outfit entries and style texts become text', () => {
    const nested = bundle('연필', 'style', 'pencil, @{bundle:수채화}', {
      negative: 'bad, @{bundle:유화}',
    })
    const r = plan({
      bundles: [...STYLES, nested],
      projects: [
        project({
          characters: [
            {
              id: 5,
              charPrompt: 'boy',
              charNegative: '',
              outfitItemIds: JSON.stringify([
                { id: 1, vars: { color: '@{bundle:유화}, red' } },
                2,
              ]),
            },
          ],
          overrides: [
            {
              id: 40,
              projectSceneId: 1,
              characterId: 5,
              placeholders: '{}',
              replacePrompt: null,
              replaceNegative: null,
              outfitItemIds: JSON.stringify([
                { id: 1, vars: { color: '@{bundle:수채화}' } },
              ]),
            },
          ],
        }),
      ],
      fragments: [
        { id: 1, text: 'shirt, @{bundle:수채화}' },
        { id: 2, text: 'plain' },
      ],
      outfitItems: [
        {
          id: 1,
          variables: JSON.stringify([
            { name: 'color', default: '@{bundle:유화}' },
          ]),
        },
        { id: 2, variables: '[]' },
      ],
      outfitPresets: [
        {
          id: 3,
          itemIds: JSON.stringify([
            { id: 1, vars: { color: '@{bundle:유화}' } },
          ]),
        },
      ],
    })
    const p = r.projects[0]
    expect(JSON.parse(p.characters[0].outfitItemIds!)).toEqual([
      { id: 1, vars: { color: 'oil painting, red' } },
      2,
    ])
    expect(JSON.parse(p.overrides[0].outfitItemIds!)).toEqual([
      { id: 1, vars: { color: 'watercolor' } },
    ])
    expect(r.fragments).toEqual([{ id: 1, text: 'shirt, watercolor' }])
    expect(r.outfitItems).toEqual([
      {
        id: 1,
        variables: JSON.stringify([{ name: 'color', default: 'oil painting' }]),
      },
    ])
    expect(JSON.parse(r.outfitPresets[0].itemIds)).toEqual([
      { id: 1, vars: { color: 'oil painting' } },
    ])
    expect(r.styleTexts).toEqual([
      {
        name: '연필',
        prompt: 'pencil, watercolor',
        negative: 'bad, oil painting',
      },
    ])
    expect(r.record.styles['연필'].prompt).toBe('pencil, watercolor')
  })
})

describe('migrateQuickState', () => {
  const record = plan({
    bundles: [
      ...STYLES,
      bundle('wc', 'wildcard', '@{bundle:수채화}\n@{bundle:유화}'),
    ],
  }).record

  it('first run converts, second run leaves it alone', () => {
    const state = {
      generalPrompt: '@{bundle:wc:seq}, 1girl, @{bundle:수채화}',
      negativePrompt: 'bad, @{bundle:유화}',
      characters: [
        { id: 'c1', name: 'A', prompt: '@{bundle:유화}', negative: '' },
      ],
      parameters: { steps: 28 },
      count: 4,
    }
    const first = migrateQuickState(state, record)
    expect(first.changed).toBe(true)
    const s = first.state as typeof state & {
      parameters: Record<string, unknown>
    }
    expect(s.generalPrompt).toBe('1girl, watercolor')
    expect(s.negativePrompt).toBe('bad, oil painting')
    expect(s.characters[0].prompt).toBe('oil painting')
    expect(s.parameters).toEqual({
      steps: 28,
      style: { mode: 'multi', ids: [101, 102], pick: 'sequential' },
    })
    const second = migrateQuickState(s, record)
    expect(second.changed).toBe(false)
    expect(second.state).toBe(s)
  })

  it('no references → unchanged', () => {
    const state = {
      generalPrompt: '1girl',
      negativePrompt: '',
      characters: [],
      parameters: {},
    }
    expect(migrateQuickState(state, record)).toEqual({ state, changed: false })
  })
})

describe('migrateQuickState outfit variables', () => {
  it('outfit entry variable values become text', () => {
    const record = plan({}).record
    const state = {
      generalPrompt: '1girl',
      characters: [
        {
          id: 'c1',
          prompt: 'boy',
          negative: '',
          outfit: [{ id: 3, vars: { color: '@{bundle:유화}, red' } }],
        },
      ],
    }
    const r = migrateQuickState(state, record)
    expect(r.changed).toBe(true)
    expect((r.state as typeof state).characters[0].outfit[0].vars.color).toBe(
      'oil painting, red',
    )
  })
})

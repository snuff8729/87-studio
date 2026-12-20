import { describe, expect, it } from 'vitest'
import { PROMPT_HAS_TAG_SRC } from '../prompt-tag-src'
import { metadataHasPromptTag } from '@/lib/prompt-tags'

const workerFn = new Function(
  `${PROMPT_HAS_TAG_SRC}\nreturn __metadataHasPromptTag`,
)() as (m: string | null, t: string) => boolean

const meta = (generalPrompt: string, chars: Array<string> = []) =>
  JSON.stringify({
    prompts: {
      generalPrompt,
      negativePrompt: 'blue hair',
      characterPrompts: chars.map((prompt) => ({ prompt })),
    },
  })

describe('PROMPT_HAS_TAG_SRC (SQL worker prompt_has_tag)', () => {
  const cases: Array<[string | null, string]> = [
    [meta('1girl, blue_hair, smile'), 'blue hair'],
    [meta('1girl, Blue Hair'), 'blue_hair'],
    [meta('1.2::blue hair::, solo'), 'blue hair'],
    [meta('{{blue hair}}, [smile]'), 'smile'],
    [meta('hatsune miku \\(vocaloid\\)'), 'hatsune miku (vocaloid)'],
    [meta('blue hair:1.3'), 'blue hair'],
    [meta('long blue hair'), 'blue hair'],
    [meta('1girl', ['red eyes, smile']), 'red eyes'],
    [meta('1girl'), 'blue hair'],
    [meta('1girl\nsmile'), 'smile'],
    [meta('1girl'), ''],
    ['not json', 'x'],
    [null, 'x'],
    [JSON.stringify({}), 'x'],
  ]
  it('matches metadataHasPromptTag on every case', () => {
    for (const [m, t] of cases) {
      expect(workerFn(m, t), `${m} / ${t}`).toBe(metadataHasPromptTag(m, t))
    }
  })
  it('sanity: positives and negatives', () => {
    expect(workerFn(meta('1girl, blue_hair'), 'blue hair')).toBe(true)
    expect(workerFn(meta('long blue hair'), 'blue hair')).toBe(false)
    // The negative prompt is not searched
    expect(workerFn(meta('1girl'), 'blue hair')).toBe(false)
  })
})

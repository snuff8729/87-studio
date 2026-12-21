import { describe, expect, it } from 'vitest'
import { normalizePromptEmphasis } from '../prompt-emphasis'
import { naiToSd } from '../nai-to-sd'

describe('normalizePromptEmphasis', () => {
  it('converts NAI curly braces to 1.05^n numeric weights', () => {
    expect(normalizePromptEmphasis('{smile}')).toBe('1.05::smile::')
    expect(normalizePromptEmphasis('{{angry}}')).toBe('1.1::angry::')
    expect(normalizePromptEmphasis('{{{open mouth}}}')).toBe('1.16::open mouth::')
    expect(normalizePromptEmphasis('{{{{blush}}}}')).toBe('1.22::blush::')
    expect(normalizePromptEmphasis('{{{{{{crossed arms}}}}}}')).toBe(
      '1.34::crossed arms::',
    )
  })

  it('converts NAI square brackets to 1/1.05^n numeric weights', () => {
    expect(normalizePromptEmphasis('[shy]')).toBe('0.95::shy::')
    expect(normalizePromptEmphasis('[[wide-eyed]]')).toBe('0.91::wide-eyed::')
    expect(normalizePromptEmphasis('[[[from side]]]')).toBe('0.86::from side::')
    expect(normalizePromptEmphasis('[[[[[[comic]]]]]]')).toBe('0.75::comic::')
  })

  it('flattens nested braces and cancels opposite weights to neutral', () => {
    expect(
      normalizePromptEmphasis(
        '{{half-closed eyes, {{annoyed}}, frown, {{parted lips}}}}',
      ),
    ).toBe('1.1::half-closed eyes::, 1.22::annoyed::, 1.1::frown::, 1.22::parted lips::')
    expect(normalizePromptEmphasis('{[smile]}')).toBe('smile')
  })

  it('normalizes existing NAI numeric weights and mixes them with braces', () => {
    expect(normalizePromptEmphasis('2.0::portrait::, -2.0::flat::')).toBe(
      '2::portrait::, -2::flat::',
    )
    expect(normalizePromptEmphasis('1::normal::, 1.0::also normal::')).toBe(
      'normal, also normal',
    )
    expect(
      normalizePromptEmphasis(
        '{{{{shaded face, scared}}}}, 3::anal beads pull::, {{face down}}',
      ),
    ).toBe('1.22::shaded face, scared::, 3::anal beads pull::, 1.1::face down::')
    expect(normalizePromptEmphasis('2::a, {b}::')).toBe('2::a::, 2.1::b::')
  })

  it('replaces unclosed outer numeric weight when a new numeric weight starts', () => {
    expect(
      normalizePromptEmphasis(
        '2::sitting, hugging own knees, 1.5::skirt hiked up, panties::, on couch',
      ),
    ).toBe(
      '2::sitting, hugging own knees::, 1.5::skirt hiked up, panties::, on couch',
    )
    expect(
      normalizePromptEmphasis(
        '2.0::cowboy shot, looking up, 2.0::hair down::, blush',
      ),
    ).toBe('2::cowboy shot, looking up, hair down::, blush')
  })

  it('repairs single-colon numeric weight typos and drops stray ::', () => {
    expect(normalizePromptEmphasis('-1::sweat::, -3:bra::, embarrassed')).toBe(
      '-1::sweat::, -3::bra::, embarrassed',
    )
    expect(normalizePromptEmphasis('close-up, head out of frame::, steam')).toBe(
      'close-up, head out of frame, steam',
    )
    expect(normalizePromptEmphasis('sex, ::1boy, tall male::, bathroom')).toBe(
      'sex, 1boy, tall male, bathroom',
    )
    expect(normalizePromptEmphasis('ass, male::tall male, bald male::')).toBe(
      'ass, male, tall male, bald male',
    )
  })

  it('repairs unbalanced brace typos without bleeding weight to later tags', () => {
    expect(
      normalizePromptEmphasis(
        '{{happy, closed eyes, smile}}, {{{{{{{{> <}}}}}}}, [[[[[[comic]]]]]], {{{{{{open mouth}}}}}}, {{{hands up}}}',
      ),
    ).toBe(
      '1.1::happy, closed eyes, smile::, 1.48::> <::, 0.75::comic::, 1.34::open mouth::, 1.16::hands up::',
    )
    expect(
      normalizePromptEmphasis(
        '{{{{blush}}}}, [[shy]], {{{[hand over own mouth}}}}, {{happy}}, smile',
      ),
    ).toBe(
      '1.22::blush::, 0.91::shy::, 1.22::hand over own mouth::, 1.1::happy::, smile',
    )
  })

  it('preserves Danbooru qualifiers, emoticons, and template tokens', () => {
    expect(
      normalizePromptEmphasis(
        "gloom (expression), {{{{atsuko's grin (meme)}}}}, star (symbol), piledriver (sex)",
      ),
    ).toBe(
      "gloom (expression), 1.22::atsuko's grin (meme)::, star (symbol), piledriver (sex)",
    )
    expect(
      normalizePromptEmphasis(
        '{{:<}}, {{:o}}, {{{:3}}}, {{{d:}}}, {{{arms up, \\o/}}}, {{{double \\m/}}}',
      ),
    ).toBe(
      '1.1:::<::, 1.1:::o::, 1.16:::3::, 1.16::d: ::, 1.16::arms up, \\o/::, 1.16::double \\m/::',
    )
    expect(
      normalizePromptEmphasis('@{slot:pose}, {{@{bundle:expr}}}'),
    ).toBe('@{slot:pose}, 1.1::@{bundle:expr}::')
  })

  it('converts SD (A1111) weight syntax while leaving Danbooru parens intact', () => {
    expect(
      normalizePromptEmphasis('(red hair:1.2), ((blue eyes)), smile'),
    ).toBe('1.2::red hair::, 1.21::blue eyes::, smile')
    expect(
      normalizePromptEmphasis(
        'ganyu \\(genshin impact\\), (smile), <lora:test:0.8> BREAK (blush:1.3)',
      ),
    ).toBe('ganyu (genshin impact), 1.1::smile::, 1.3::blush::')
  })

  it('produces valid syntax round-trippable by naiToSd for ComfyUI', () => {
    const normalized = normalizePromptEmphasis(
      '{{angry}}, [[wide-eyed]], 2.0::portrait::, {{{d:}}}',
    )
    expect(naiToSd(normalized)).toBe(
      '(angry:1.1), (wide-eyed:0.91), (portrait:2), (d::1.16) ',
    )
  })
})

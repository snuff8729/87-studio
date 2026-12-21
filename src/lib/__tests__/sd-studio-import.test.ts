import { describe, expect, it } from 'vitest'
import { strToU8, zipSync } from 'fflate'
import {
  buildLibraryPieceOptions,
  decodeZipEntryName,
  inspectSdStudioJson,
  isCharacterOrOutfitPiece,
  parseSdStudioFile,
  readSdStudioFiles,
} from '../sd-studio-import'
import type { SdStudioFile } from '../sd-studio-import'

describe('parseSdStudioFile', () => {
  it('throws on invalid input (missing name)', () => {
    expect(() => parseSdStudioFile({ scenes: {} })).toThrow(
      'Invalid SD Studio file',
    )
  })

  it('throws on invalid input (missing scenes)', () => {
    expect(() => parseSdStudioFile({ name: 'test' })).toThrow(
      'Invalid SD Studio file',
    )
  })

  it('throws on invalid input (scenes is not object)', () => {
    expect(() => parseSdStudioFile({ name: 'test', scenes: 'bad' })).toThrow(
      'Invalid SD Studio file',
    )
  })

  it('parses empty scenes', () => {
    const result = parseSdStudioFile({ name: 'Empty Pack', scenes: {} })
    expect(result.name).toBe('Empty Pack')
    expect(result.scenes).toEqual([])
    expect(result.libraryPieces).toEqual([])
  })

  it('parses a simple scene with no slots', () => {
    const input: SdStudioFile = {
      name: 'Test Pack',
      scenes: {
        scene1: { name: 'Smile', slots: [] },
      },
    }
    const result = parseSdStudioFile(input)
    expect(result.name).toBe('Test Pack')
    expect(result.scenes).toHaveLength(1)
    expect(result.scenes[0].name).toBe('Smile')
    expect(result.scenes[0].placeholders).toEqual({})
    expect(result.scenes[0].sortOrder).toBe(0)
  })

  it('parses scene with single slot single alternative', () => {
    const input: SdStudioFile = {
      name: 'Pack',
      scenes: {
        s1: {
          name: 'Standing',
          slots: [[{ prompt: 'standing, full body' }]],
        },
      },
    }
    const result = parseSdStudioFile(input)
    expect(result.scenes).toHaveLength(1)
    expect(result.scenes[0].name).toBe('Standing')
    expect(result.scenes[0].placeholders._template).toBe('standing, full body')
  })

  it('computes cartesian product for multiple slot groups', () => {
    const input: SdStudioFile = {
      name: 'Pack',
      scenes: {
        s1: {
          name: 'Pose',
          slots: [
            [{ prompt: 'A' }, { prompt: 'B' }],
            [{ prompt: '1' }, { prompt: '2' }],
          ],
        },
      },
    }
    const result = parseSdStudioFile(input)
    // 2×2 = 4 combinations
    expect(result.scenes).toHaveLength(4)
    expect(result.scenes[0].name).toBe('Pose.1')
    expect(result.scenes[0].placeholders._template).toBe('A, 1')
    expect(result.scenes[1].name).toBe('Pose.2')
    expect(result.scenes[1].placeholders._template).toBe('A, 2')
    expect(result.scenes[2].name).toBe('Pose.3')
    expect(result.scenes[2].placeholders._template).toBe('B, 1')
    expect(result.scenes[3].name).toBe('Pose.4')
    expect(result.scenes[3].placeholders._template).toBe('B, 2')
  })

  it('merges multi-slot alternatives with NAI wildcard mode', () => {
    const input: SdStudioFile = {
      name: 'Pack',
      scenes: {
        s1: {
          name: 'Pose',
          slots: [
            [{ prompt: '<lib.clothed>' }],
            [{ prompt: 'standing' }],
            [
              { prompt: 'smile' },
              { prompt: 'grin' },
              { prompt: 'off', enabled: false },
            ],
          ],
        },
      },
      library: {
        lib: { name: 'lib', pieces: [{ name: 'clothed', prompt: '' }] },
      },
    }
    const result = parseSdStudioFile(input, { multiSlotMode: 'wildcard' })
    expect(result.scenes).toHaveLength(1)
    expect(result.scenes[0].name).toBe('Pose')
    expect(result.scenes[0].placeholders._template).toBe(
      'standing, ||smile|grin||',
    )
  })

  it('deduplicates identical cleaned alternatives in wildcard mode', () => {
    const input: SdStudioFile = {
      name: 'Pack',
      scenes: {
        s1: {
          name: 'Same',
          slots: [[{ prompt: 'a, ' }, { prompt: ' a ' }]],
        },
      },
    }
    const result = parseSdStudioFile(input, { multiSlotMode: 'wildcard' })
    expect(result.scenes[0].placeholders._template).toBe('a')
  })

  it('keeps only the first enabled alternative in first mode', () => {
    const input: SdStudioFile = {
      name: 'Pack',
      scenes: {
        s1: {
          name: 'Pose',
          slots: [
            [
              { prompt: 'disabled', enabled: false },
              { prompt: 'first' },
              { prompt: 'second' },
            ],
            [{ prompt: 'one' }, { prompt: 'two' }],
          ],
        },
      },
    }
    const result = parseSdStudioFile(input, { multiSlotMode: 'first' })
    expect(result.scenes).toHaveLength(1)
    expect(result.scenes[0].name).toBe('Pose')
    expect(result.scenes[0].placeholders._template).toBe('first, one')
  })

  it('parses sdstudio-scene-bundle format with array scenes and sourceProjectName', () => {
    const input: SdStudioFile = {
      kind: 'sdstudio-scene-bundle',
      version: 1,
      sourceProjectName: 'folder/My Bundle',
      exportedAt: '2026-07-10T22:08:01.214Z',
      scenes: [
        { name: 'Scene A', slots: [[{ prompt: 'tag1, tag2' }]] },
        { name: 'Scene B', slots: [[{ prompt: 'tag3' }]] },
      ],
    }
    const result = parseSdStudioFile(input)
    expect(result.name).toBe('My Bundle')
    expect(result.scenes).toHaveLength(2)
    expect(result.scenes[0].name).toBe('Scene A')
    expect(result.scenes[0].placeholders._template).toBe('tag1, tag2')
    expect(result.scenes[1].name).toBe('Scene B')
  })

  it('uses fallbackName for scene-bundle when sourceProjectName is absent', () => {
    const input: SdStudioFile = {
      kind: 'sdstudio-scene-bundle',
      scenes: [{ name: 'Only', slots: [[{ prompt: 'x' }]] }],
    }
    const result = parseSdStudioFile(input, { fallbackName: 'Fallback Pack' })
    expect(result.name).toBe('Fallback Pack')
  })

  it('trims leading and trailing whitespace from scene names', () => {
    const input: SdStudioFile = {
      name: 'Pack',
      scenes: {
        s1: { name: '  Missionary position ', slots: [[{ prompt: 'a' }]] },
        s2: { name: 'Missionary position', slots: [[{ prompt: 'b' }]] },
      },
    }
    const result = parseSdStudioFile(input)
    expect(result.scenes[0].name).toBe('Missionary position')
    expect(result.scenes[1].name).toBe('Missionary position (2)')
  })

  it('filters out disabled alternatives', () => {
    const input: SdStudioFile = {
      name: 'Pack',
      scenes: {
        s1: {
          name: 'Test',
          slots: [
            [{ prompt: 'enabled' }, { prompt: 'disabled', enabled: false }],
          ],
        },
      },
    }
    const result = parseSdStudioFile(input)
    expect(result.scenes).toHaveLength(1)
    expect(result.scenes[0].placeholders._template).toBe('enabled')
  })

  it('resolves library references', () => {
    const input: SdStudioFile = {
      name: 'Pack',
      scenes: {
        s1: {
          name: 'WithLib',
          slots: [[{ prompt: '<poses.standing>' }]],
        },
      },
      library: {
        poses: {
          name: 'Poses',
          pieces: [{ name: 'standing', prompt: 'standing, full body' }],
        },
      },
    }
    const result = parseSdStudioFile(input)
    expect(result.scenes[0].placeholders._template).toBe('standing, full body')
    expect(result.libraryPieces).toContain('standing')
  })

  it('merges extraLibraries and respects enabledLibraryPieces allow-list', () => {
    const input: SdStudioFile = {
      name: 'Pack',
      scenes: {
        s1: {
          name: 'Combo',
          slots: [[{ prompt: '<lib.clothed>, <lib.action>, smile' }]],
        },
      },
      library: {
        lib: {
          name: 'lib',
          pieces: [{ name: 'clothed', prompt: '' }],
        },
      },
    }
    const extraLibraries = {
      lib: {
        name: 'lib',
        pieces: [
          { name: 'clothed', prompt: 'school uniform' },
          { name: 'action', prompt: 'headpat' },
        ],
      },
    }

    // Only allow lib.action (exclude lib.clothed)
    const filtered = parseSdStudioFile(input, {
      extraLibraries,
      enabledLibraryPieces: new Set(['lib.action']),
    })
    expect(filtered.scenes[0].placeholders._template).toBe('headpat, smile')

    // Allow both
    const both = parseSdStudioFile(input, {
      extraLibraries,
      enabledLibraryPieces: new Set(['lib.action', 'lib.clothed']),
    })
    expect(both.scenes[0].placeholders._template).toBe(
      'school uniform, headpat, smile',
    )
  })

  it('replaces unmatched library references with empty string', () => {
    const input: SdStudioFile = {
      name: 'Pack',
      scenes: {
        s1: {
          name: 'Missing',
          slots: [[{ prompt: 'text, <missing.ref>, more' }]],
        },
      },
    }
    const result = parseSdStudioFile(input)
    expect(result.scenes[0].placeholders._template).toBe('text, more')
  })

  it('cleans double commas and extra whitespace', () => {
    const input: SdStudioFile = {
      name: 'Pack',
      scenes: {
        s1: {
          name: 'Clean',
          slots: [[{ prompt: '  a, , , b  ' }]],
        },
      },
    }
    const result = parseSdStudioFile(input)
    expect(result.scenes[0].placeholders._template).toBe('a, b')
  })

  it('deduplicates scene names', () => {
    const input: SdStudioFile = {
      name: 'Pack',
      scenes: {
        s1: { name: 'Dup', slots: [[{ prompt: 'a' }]] },
        s2: { name: 'Dup', slots: [[{ prompt: 'b' }]] },
      },
    }
    const result = parseSdStudioFile(input)
    expect(result.scenes).toHaveLength(2)
    expect(result.scenes[0].name).toBe('Dup')
    expect(result.scenes[1].name).toBe('Dup (2)')
  })

  it('uses scene key as fallback name', () => {
    const input: SdStudioFile = {
      name: 'Pack',
      scenes: {
        my_key: { name: '', slots: [[{ prompt: 'test' }]] },
      },
    }
    const result = parseSdStudioFile(input)
    expect(result.scenes[0].name).toBe('my_key')
  })

  it('assigns incrementing sort orders across scenes', () => {
    const input: SdStudioFile = {
      name: 'Pack',
      scenes: {
        s1: { name: 'A', slots: [[{ prompt: 'a' }]] },
        s2: { name: 'B', slots: [[{ prompt: 'b' }]] },
        s3: { name: 'C', slots: [[{ prompt: 'c' }]] },
      },
    }
    const result = parseSdStudioFile(input)
    expect(result.scenes.map((s) => s.sortOrder)).toEqual([0, 1, 2])
  })

  it('handles all slot groups disabled', () => {
    const input: SdStudioFile = {
      name: 'Pack',
      scenes: {
        s1: {
          name: 'AllDisabled',
          slots: [[{ prompt: 'x', enabled: false }]],
        },
      },
    }
    const result = parseSdStudioFile(input)
    expect(result.scenes).toHaveLength(1)
    expect(result.scenes[0].placeholders).toEqual({})
  })

  it('skips empty prompts in combination', () => {
    const input: SdStudioFile = {
      name: 'Pack',
      scenes: {
        s1: {
          name: 'Empty',
          slots: [[{ prompt: '' }, { prompt: 'valid' }]],
        },
      },
    }
    const result = parseSdStudioFile(input)
    expect(result.scenes).toHaveLength(2)
    expect(result.scenes[1].placeholders._template).toBe('valid')
  })

  it('unifies mixed emphasis syntaxes to N::tag:: by default and allows opting out', () => {
    const input: SdStudioFile = {
      name: 'Mixed',
      scenes: {
        s1: {
          name: 'MixedScene',
          slots: [
            [
              {
                prompt:
                  '{{angry}}, [[shy]], 2.0::portrait::, -3:bra::, (blush:1.2), gloom (expression)',
              },
            ],
          ],
        },
      },
    }

    const unified = parseSdStudioFile(input)
    expect(unified.scenes[0].placeholders._template).toBe(
      '1.1::angry::, 0.91::shy::, 2::portrait::, -3::bra::, 1.2::blush::, gloom (expression)',
    )

    const raw = parseSdStudioFile(input, { normalizeEmphasis: false })
    expect(raw.scenes[0].placeholders._template).toBe(
      '{{angry}}, [[shy]], 2.0::portrait::, -3:bra::, (blush:1.2), gloom (expression)',
    )
  })

  it('deduplicates equivalent emphasis forms in wildcard mode when normalized', () => {
    const input: SdStudioFile = {
      name: 'WildcardNorm',
      scenes: {
        s1: {
          name: 'SameWeight',
          slots: [[{ prompt: '{{smile}}' }, { prompt: '1.1::smile::' }]],
        },
      },
    }
    const result = parseSdStudioFile(input, { multiSlotMode: 'wildcard' })
    expect(result.scenes[0].placeholders._template).toBe('1.1::smile::')
  })
})

describe('inspectSdStudioJson & readSdStudioFiles', () => {
  it('classifies standalone library JSON without throwing', () => {
    const inspected = inspectSdStudioJson(
      {
        name: '에셋봇 프롬프트조각',
        version: 1,
        pieces: [{ name: 'eyes', prompt: 'purple eyes', multi: false }],
      },
      'pieces.json',
    )
    expect(inspected.kind).toBe('library')
    if (inspected.kind === 'library') {
      expect(inspected.library.name).toBe('에셋봇 프롬프트조각')
      expect(inspected.library.pieces).toHaveLength(1)
    }
  })

  it('identifies character/outfit pieces and defaults them OFF', () => {
    expect(isCharacterOrOutfitPiece('clothed')).toBe(true)
    expect(isCharacterOrOutfitPiece('nsfw clothed')).toBe(true)
    expect(isCharacterOrOutfitPiece('eyes')).toBe(true)
    expect(isCharacterOrOutfitPiece('구도')).toBe(true)
    expect(isCharacterOrOutfitPiece('received headpat')).toBe(false)

    const pack = inspectSdStudioJson(
      {
        name: 'Pack',
        scenes: {
          s1: {
            name: 'S1',
            slots: [[{ prompt: '<lib.clothed>, <lib.headpat>' }]],
          },
        },
        library: {
          lib: { name: 'lib', pieces: [{ name: 'clothed', prompt: '' }] },
        },
      },
      'pack.json',
    )
    const lib = inspectSdStudioJson(
      {
        name: 'lib',
        version: 1,
        pieces: [
          { name: 'clothed', prompt: 'shirt, skirt' },
          { name: 'headpat', prompt: 'pov hands, headpat' },
        ],
      },
      'lib.json',
    )

    expect(pack.kind).toBe('project')
    expect(lib.kind).toBe('library')
    if (pack.kind !== 'library' && lib.kind === 'library') {
      const { options, defaultEnabled } = buildLibraryPieceOptions(
        [pack],
        [lib],
      )
      expect(options).toHaveLength(2)
      expect(defaultEnabled.has('lib.headpat')).toBe(true)
      expect(defaultEnabled.has('lib.clothed')).toBe(false)
    }
  })

  it('extracts mixed project, scene-bundle, and library JSONs from a ZIP archive', () => {
    const projectJson = JSON.stringify({
      name: 'Main Pack',
      scenes: {
        a: { name: 'A', slots: [[{ prompt: '<pieceLib.hug>, smile' }]] },
      },
    })
    const bundleJson = JSON.stringify({
      kind: 'sdstudio-scene-bundle',
      sourceProjectName: 'sub/Bundle Pack',
      scenes: [{ name: 'B', slots: [[{ prompt: 'wave' }]] }],
    })
    const libJson = JSON.stringify({
      name: 'pieceLib',
      version: 1,
      pieces: [{ name: 'hug', prompt: 'hugging' }],
    })

    const zipped = zipSync({
      'nested/main.json': strToU8(projectJson),
      'bundle.json': strToU8(bundleJson),
      'pieces.json': strToU8(libJson),
      'readme.txt': strToU8('ignored'),
    })

    const result = readSdStudioFiles([{ name: 'archive.zip', bytes: zipped }])
    expect(result.errors).toEqual([])
    expect(result.packs).toHaveLength(2)
    expect(result.libraries).toHaveLength(1)
    expect(result.packs.map((p) => p.defaultName).sort()).toEqual([
      'Bundle Pack',
      'Main Pack',
    ])
  })

  it('decodes CP949/EUC-KR Latin-1 mojibake ZIP entry names cleanly', () => {
    // 'NSFW2차수정.json' encoded in EUC-KR bytes interpreted as Latin-1
    const latin1Mojibake = 'NSFW2\xc2\xf7\xbc\xf6\xc1\xa4.json'
    expect(decodeZipEntryName(latin1Mojibake)).toBe('NSFW2차수정.json')
    // Already-decoded UTF-8 Hangul stays untouched
    expect(decodeZipEntryName('천박순애 씬.json')).toBe('천박순애 씬.json')
  })
})

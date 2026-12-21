import { describe, expect, it } from 'vitest'
import {
  DEFAULT_COMFY_REFERENCE,
  apiHasRefNode,
  buildSnapRefImageMeta,
  evaluateItemLimits,
  inferBackendFromAdapter,
  inspectApiRefNode,
  resolveAnimaMode,
  resolveEffectiveBackend,
  sanitizeComfyReference,
  sanitizeComfyRefsSnapshot,
  snapRefPromptHint,
  snapRefWarnings,
} from '../comfy-refs'
import type { ApiPrompt, ComfySnapRefStatus } from '../comfy-types'

const statusBoth: ComfySnapRefStatus = {
  anima: {
    installed: true,
    adapters: {
      'snapref_v3.safetensors': {
        modes: ['cs', 'char', 'style', 'duo'],
        style: true,
        duo: true,
      },
      'snapref_v2a.safetensors': {
        modes: ['cs', 'char'],
        style: false,
        duo: false,
      },
    },
  },
  moss: {
    installed: true,
    adapters: ['snapref_moss_v1_pre1.safetensors'],
    maxReferences: 4,
    mattingReady: false,
  },
}

describe('sanitizeComfyReference', () => {
  it('fills defaults and clamps values', () => {
    expect(sanitizeComfyReference(undefined)).toEqual(DEFAULT_COMFY_REFERENCE)
    expect(
      sanitizeComfyReference({
        enabled: true,
        fidelity: 1.5,
        strength: -0.2,
        twoCharacters: 1,
        background: 'remove',
        adapter: '  snapref_v3.safetensors  ',
      }),
    ).toEqual({
      enabled: true,
      fidelity: 1,
      strength: 0,
      twoCharacters: true,
      background: 'remove',
      adapter: 'snapref_v3.safetensors',
    })
    expect(sanitizeComfyReference({ adapter: 'auto' }).adapter).toBeUndefined()
  })
})

describe('inspectApiRefNode & backend inference', () => {
  it('detects Anima vs Moss from adapter name and CLIP link', () => {
    const animaApi: ApiPrompt = {
      '5': {
        class_type: 'Studio87Reference',
        inputs: {
          model: ['1', 0],
          vae: ['1', 2],
          clip: ['1', 1],
          adapter: 'snapref_v3.safetensors',
          references: '',
        },
      },
    }
    expect(apiHasRefNode(animaApi)).toBe(true)
    expect(inspectApiRefNode(animaApi)).toEqual({
      hasRefNode: true,
      backendHint: 'anima',
      defaultAdapter: 'snapref_v3.safetensors',
    })

    const mossApi: ApiPrompt = {
      '5': {
        class_type: 'Studio87Reference',
        inputs: {
          model: ['1', 0],
          vae: ['1', 2],
          adapter: 'moss:snapref_moss_v1_pre1.safetensors',
          references: '',
        },
      },
    }
    expect(inspectApiRefNode(mossApi)).toEqual({
      hasRefNode: true,
      backendHint: 'moss',
      defaultAdapter: 'moss:snapref_moss_v1_pre1.safetensors',
    })

    const mossNoClipAuto: ApiPrompt = {
      '5': {
        class_type: 'Studio87Reference',
        inputs: {
          model: ['1', 0],
          vae: ['1', 2],
          adapter: 'auto',
          references: '',
        },
      },
    }
    expect(inspectApiRefNode(mossNoClipAuto).backendHint).toBe('moss')
  })

  it('prefers adapter override over workflow hint', () => {
    expect(inferBackendFromAdapter('moss:foo.safetensors', true)).toBe('moss')
    expect(
      resolveEffectiveBackend({
        workflowHint: 'anima',
        adapterOverride: 'moss:snapref_moss_v1_pre1.safetensors',
        status: statusBoth,
      }),
    ).toBe('moss')
    expect(
      resolveEffectiveBackend({
        workflowHint: 'unknown',
        status: { ...statusBoth, anima: { installed: false, adapters: {} } },
      }),
    ).toBe('moss')
  })
})

describe('resolveAnimaMode (auto-Mix)', () => {
  it('returns single mode when all active cards match, mix when mixed', () => {
    expect(
      resolveAnimaMode([
        { mode: 'character&style', strength: 1 },
        { mode: 'character&style', strength: 0.5 },
      ]),
    ).toBe('character&style')
    expect(
      resolveAnimaMode([
        { mode: 'character', strength: 1 },
        { mode: 'style', strength: 0 }, // ignored because strength 0
      ]),
    ).toBe('character')
    expect(
      resolveAnimaMode([
        { mode: 'character', strength: 1 },
        { mode: 'style', strength: 0.8 },
      ]),
    ).toBe('mix')
  })
})

describe('evaluateItemLimits', () => {
  it('enforces Moss max 4 and Anima two-character max 2 chars + styles', () => {
    const five = Array.from({ length: 5 }, (_, i) => ({
      id: i + 1,
      enabled: 1,
      strength: 1,
      mode: 'character&style',
    }))
    const moss = evaluateItemLimits(five, 'moss', false)
    expect(moss.filter((r) => r.applied)).toHaveLength(4)
    expect(moss[4]).toMatchObject({ applied: false, reason: 'cap' })

    const duoMix = [
      { id: 1, enabled: 1, strength: 1, mode: 'character' },
      { id: 2, enabled: 1, strength: 1, mode: 'character' },
      { id: 3, enabled: 1, strength: 1, mode: 'character' },
      { id: 4, enabled: 1, strength: 1, mode: 'style' },
    ]
    const animaDuo = evaluateItemLimits(duoMix, 'anima', true)
    expect(animaDuo.map((r) => [r.applied, r.reason])).toEqual([
      [true, undefined],
      [true, undefined],
      [false, 'duoCap'],
      [true, undefined],
    ])
  })
})

describe('snapRefWarnings & promptHint', () => {
  it('reports missing ref node, adapter capability mismatch, and moss matting', () => {
    expect(
      snapRefWarnings({
        enabled: true,
        hasRefNode: false,
        backend: 'anima',
        config: {
          ...DEFAULT_COMFY_REFERENCE,
          enabled: true,
          twoCharacters: true,
          adapter: 'snapref_v2a.safetensors',
        },
        items: [
          { enabled: 1, strength: 1, mode: 'character' },
          { enabled: 1, strength: 1, mode: 'style' },
        ],
        status: statusBoth,
      }),
    ).toEqual(['noRefNode', 'adapterNoStyle', 'adapterNoDuo'])

    expect(
      snapRefWarnings({
        enabled: true,
        hasRefNode: true,
        backend: 'moss',
        config: {
          ...DEFAULT_COMFY_REFERENCE,
          enabled: true,
          background: 'remove',
        },
        items: [{ enabled: 1, strength: 1 }],
        status: statusBoth,
      }),
    ).toEqual(['mossNoMatting'])
  })

  it('picks the right prompt hint per mode', () => {
    expect(
      snapRefPromptHint(
        'anima',
        { ...DEFAULT_COMFY_REFERENCE, enabled: true },
        [{ enabled: 1, strength: 1, mode: 'style' }],
      ),
    ).toBe('styleOnly')
    expect(
      snapRefPromptHint(
        'anima',
        { ...DEFAULT_COMFY_REFERENCE, enabled: true, twoCharacters: true },
        [{ enabled: 1, strength: 1, mode: 'character&style' }],
      ),
    ).toBe('twoCharacters')
    expect(
      snapRefPromptHint(
        'moss',
        { ...DEFAULT_COMFY_REFERENCE, enabled: true, twoCharacters: true },
        [{ enabled: 1, strength: 1 }],
      ),
    ).toBe('sceneOnly')
  })
})

describe('buildSnapRefImageMeta & sanitizeComfyRefsSnapshot', () => {
  it('builds compact metadata for Anima and Moss', () => {
    const snap = sanitizeComfyRefsSnapshot({
      enabled: true,
      fidelity: 0.85,
      strength: 1.2,
      twoCharacters: true,
      background: 'keep',
      items: [
        {
          id: 1,
          filePath: 'data/references/1/a.png',
          thumbnailPath: null,
          mode: 'character',
          strength: 1.0,
        },
        {
          id: 2,
          filePath: 'data/references/1/b.png',
          thumbnailPath: null,
          mode: 'style',
          strength: 0.7,
        },
      ],
    })!
    expect(snap).toBeDefined()
    expect(buildSnapRefImageMeta(snap, 'anima', 'snapref_v3.safetensors')).toEqual({
      backend: 'anima',
      adapter: 'snapref_v3.safetensors',
      mode: 'mix',
      fidelity: 0.85,
      twoCharacters: true,
      items: [
        { mode: 'character', strength: 1 },
        { mode: 'style', strength: 0.7 },
      ],
    })
    expect(
      buildSnapRefImageMeta(snap, 'moss', 'moss:snapref_moss_v1_pre1.safetensors'),
    ).toEqual({
      backend: 'moss',
      adapter: 'snapref_moss_v1_pre1.safetensors',
      fidelity: 0.85,
      strength: 1.2,
      background: 'keep',
      items: [{ strength: 1 }, { strength: 0.7 }],
    })
  })
})

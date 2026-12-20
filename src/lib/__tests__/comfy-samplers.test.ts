import { describe, expect, it } from 'vitest'
import {
  naiSamplerToComfy,
  naiSchedulerToComfy,
  styleComfySampler,
} from '../comfy-samplers'

const SAMPLERS = [
  'euler',
  'euler_ancestral',
  'dpmpp_2m',
  'dpmpp_2s_ancestral',
  'dpmpp_sde',
  'dpmpp_2m_sde',
  'ddim',
]
const SCHEDULERS = ['simple', 'normal', 'karras', 'exponential']

describe('naiSamplerToComfy', () => {
  it('maps NAI names', () => {
    expect(naiSamplerToComfy('k_euler_ancestral', SAMPLERS)).toBe(
      'euler_ancestral',
    )
    expect(naiSamplerToComfy('k_euler', SAMPLERS)).toBe('euler')
    expect(naiSamplerToComfy('k_dpmpp_2m', SAMPLERS)).toBe('dpmpp_2m')
    expect(naiSamplerToComfy('k_dpmpp_2s_ancestral', SAMPLERS)).toBe(
      'dpmpp_2s_ancestral',
    )
    expect(naiSamplerToComfy('k_dpmpp_sde', SAMPLERS)).toBe('dpmpp_sde')
    expect(naiSamplerToComfy('k_dpmpp_2m_sde', SAMPLERS)).toBe('dpmpp_2m_sde')
    expect(naiSamplerToComfy('ddim_v3', SAMPLERS)).toBe('ddim')
  })
  it('undefined when not available', () => {
    expect(naiSamplerToComfy('k_dpmpp_2m', ['euler'])).toBeUndefined()
    expect(naiSamplerToComfy('nonsense', SAMPLERS)).toBeUndefined()
  })
})

describe('naiSchedulerToComfy', () => {
  it('maps NAI names', () => {
    expect(naiSchedulerToComfy('native', SCHEDULERS)).toBe('normal')
    expect(naiSchedulerToComfy('karras', SCHEDULERS)).toBe('karras')
    expect(naiSchedulerToComfy('exponential', SCHEDULERS)).toBe('exponential')
  })
  it('undefined when not available', () => {
    expect(naiSchedulerToComfy('polyexponential', SCHEDULERS)).toBeUndefined()
    expect(naiSchedulerToComfy('karras', ['simple'])).toBeUndefined()
  })
})

describe('styleComfySampler', () => {
  const lists = { samplers: SAMPLERS, schedulers: SCHEDULERS }
  it('prefers the style ComfyUI names', () => {
    expect(
      styleComfySampler(
        {
          sampler: 'k_euler',
          scheduler: 'native',
          comfySampler: 'dpmpp_2m',
          comfyScheduler: 'karras',
        },
        lists,
      ),
    ).toEqual({ sampler: 'dpmpp_2m', scheduler: 'karras' })
  })
  it('falls back to the NovelAI names mapped, per item', () => {
    expect(
      styleComfySampler(
        { sampler: 'k_euler', scheduler: 'native', comfySampler: 'ddim' },
        lists,
      ),
    ).toEqual({ sampler: 'ddim', scheduler: 'normal' })
  })
  it('ComfyUI names need no list; unmapped NovelAI names are dropped', () => {
    expect(styleComfySampler({ comfySampler: 'x_new' }, null)).toEqual({
      sampler: 'x_new',
    })
    expect(styleComfySampler({ sampler: 'k_euler' }, null)).toEqual({})
    expect(styleComfySampler({ scheduler: 'polyexponential' }, lists)).toEqual(
      {},
    )
  })
})

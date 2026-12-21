import { describe, expect, it } from 'vitest'
import {
  DEFAULT_OUTLINE_CONFIG,
  DEFAULT_POSTPROCESS_CONFIG,
  configForProject,
  hasActivePostprocess,
  outlineConfigHash,
  parseHexRgb,
  postprocessFromProjectParams,
  resolveDisplayImage,
  sanitizeHexColor,
  sanitizeOutlineConfig,
  sanitizePostprocessConfig,
} from '../postprocess'

describe('postprocess config sanitization', () => {
  it('returns defaults for null/invalid inputs', () => {
    expect(sanitizeOutlineConfig(null)).toEqual(DEFAULT_OUTLINE_CONFIG)
    expect(sanitizePostprocessConfig(undefined)).toEqual(
      DEFAULT_POSTPROCESS_CONFIG,
    )
  })

  it('clamps numeric ranges and normalizes hex color', () => {
    expect(
      sanitizeOutlineConfig({
        enabled: true,
        color: 'FF00AA',
        width: 999,
        feather: -5,
        opacity: 150,
      }),
    ).toEqual({
      enabled: true,
      color: '#ff00aa',
      width: 64,
      feather: 0,
      opacity: 100,
    })

    expect(
      sanitizeOutlineConfig({
        enabled: true,
        color: 'not-a-color',
        width: 0,
        feather: 25.44,
        opacity: -10,
      }),
    ).toEqual({
      enabled: true,
      color: '#ffffff',
      width: 1,
      feather: 20,
      opacity: 0,
    })
  })

  it('parses hex RGB and extracts from project parameters JSON', () => {
    expect(sanitizeHexColor('#AbCdEf')).toBe('#abcdef')
    expect(parseHexRgb('#ff8000')).toEqual([255, 128, 0])

    const cfg = postprocessFromProjectParams(
      JSON.stringify({
        width: 832,
        postprocess: {
          autoRemoveBackground: true,
          outline: { enabled: true, color: '#112233', width: 8 },
        },
      }),
    )
    expect(cfg.autoRemoveBackground).toBe(true)
    expect(cfg.outline.enabled).toBe(true)
    expect(cfg.outline.color).toBe('#112233')
    expect(cfg.outline.width).toBe(8)
    expect(hasActivePostprocess(cfg)).toBe(true)
    expect(hasActivePostprocess(DEFAULT_POSTPROCESS_CONFIG)).toBe(false)
  })
})

describe('resolveDisplayImage', () => {
  const opaqueImg = {
    id: 10,
    projectId: 1,
    filePath: './data/images/1/a.png',
    thumbnailPath: './data/thumbnails/1/a.png',
    hasAlpha: 0,
    cutoutPath: null,
    cutoutThumbnailPath: null,
  }

  const cutoutImg = {
    ...opaqueImg,
    cutoutPath: './data/cutouts/1/a.png',
    cutoutThumbnailPath: './data/cutout-thumbnails/1/a.png',
  }

  const rgbaImg = {
    ...opaqueImg,
    hasAlpha: 1,
  }

  const outlineOn = sanitizePostprocessConfig({
    outline: { enabled: true, color: '#ffffff', width: 6, feather: 1, opacity: 100 },
  })

  it('serves raw original for opaque image even when outline is enabled', () => {
    const r = resolveDisplayImage(opaqueImg, outlineOn, { size: 'thumb' })
    expect(r).toEqual({
      src: '/api/thumbnails/1/a.png',
      isTransparent: false,
      isProcessed: false,
      hasCutout: false,
    })
  })

  it('serves static cutout when outline is disabled', () => {
    const r = resolveDisplayImage(cutoutImg, DEFAULT_POSTPROCESS_CONFIG, {
      size: 'thumb',
    })
    expect(r).toEqual({
      src: '/api/cutout-thumbnails/1/a.png',
      isTransparent: true,
      isProcessed: true,
      hasCutout: true,
    })
  })

  it('serves processed endpoint when outline is enabled for cutout or native RGBA', () => {
    const hash = outlineConfigHash(outlineOn.outline)
    const rCutout = resolveDisplayImage(cutoutImg, outlineOn, { size: 'full' })
    expect(rCutout.src).toBe(`/api/processed-images/10?size=full&v=${hash}&c=1`)
    expect(rCutout.isTransparent).toBe(true)
    expect(rCutout.isProcessed).toBe(true)

    const rRgba = resolveDisplayImage(rgbaImg, outlineOn, { size: 'thumb' })
    expect(rRgba.src).toBe(`/api/processed-images/10?size=thumb&v=${hash}&c=0`)
    expect(rRgba.isTransparent).toBe(true)
    expect(rRgba.hasCutout).toBe(false)
  })

  it('respects showOriginal override', () => {
    const r = resolveDisplayImage(cutoutImg, outlineOn, {
      size: 'full',
      showOriginal: true,
    })
    expect(r).toEqual({
      src: '/api/images/1/a.png',
      isTransparent: false,
      isProcessed: false,
      hasCutout: true,
    })
  })

  it('resolves project vs quick config map', () => {
    const map = {
      quick: outlineOn,
      projects: { 2: DEFAULT_POSTPROCESS_CONFIG },
    }
    expect(configForProject(map, null)).toBe(outlineOn)
    expect(configForProject(map, 2)).toBe(DEFAULT_POSTPROCESS_CONFIG)
    expect(configForProject(map, 99)).toEqual(DEFAULT_POSTPROCESS_CONFIG)
  })
})

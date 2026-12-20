import { describe, expect, it } from 'vitest'
import { screenFromLocation, screenLabel } from '../screen'

describe('screenFromLocation', () => {
  it('parses the workspace route and scene', () => {
    expect(screenFromLocation('/workspace/3', { scene: 12 })).toEqual({
      route: '/workspace/3',
      projectId: 3,
      sceneId: 12,
    })
    expect(
      screenFromLocation('/workspace/3/', { scene: '7', tab: 'chars' }),
    ).toEqual({
      route: '/workspace/3/',
      projectId: 3,
      sceneId: 7,
      workspaceTab: 'chars',
    })
  })

  it('parses gallery detail and filters', () => {
    expect(screenFromLocation('/gallery/88', {})).toEqual({
      route: '/gallery/88',
      imageId: 88,
    })
    expect(
      screenFromLocation('/gallery', { project: 2, favorite: true }),
    ).toEqual({
      route: '/gallery',
      galleryFilters: { project: '2', favorite: 'true' },
    })
  })

  it('parses library, bundles, styles and image overlays', () => {
    expect(
      screenFromLocation('/characters', { tab: 'outfits', id: 5 }),
    ).toEqual({
      route: '/characters',
      libraryTab: 'outfits',
      libraryId: 5,
      outfitItemId: 5,
    })
    expect(screenFromLocation('/bundles', { bundle: 'hair' })).toEqual({
      route: '/bundles',
      bundle: 'hair',
    })
    expect(screenFromLocation('/styles', { style: '4' })).toEqual({
      route: '/styles',
      styleId: 4,
    })
    expect(screenFromLocation('/', { imageDetail: 9 })).toEqual({
      route: '/',
      imageId: 9,
    })
  })
})

describe('screenLabel', () => {
  it('prefers the title', () => {
    expect(screenLabel({ route: '/gallery', title: 'Gallery' })).toBe('Gallery')
  })

  it('builds a label from ids', () => {
    expect(
      screenLabel({
        route: '/workspace/3',
        title: '',
        projectId: 3,
        sceneId: 12,
      }),
    ).toBe('Workspace · Project 3 · Scene 12')
  })
})

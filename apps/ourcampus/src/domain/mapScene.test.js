import { describe, expect, it } from 'vitest'
import { getLocationMapPosition, getRouteMapPoints, isMapScene } from './mapScene.js'
import { locationRepository } from '../data/locations.js'
import { campusRouteGraph } from '../data/routeGraph.js'
import { REPO_BUILDING_BY_ID } from '../data/sharedRepoBuildings.js'

describe('map scene helpers', () => {
  it('accepts only supported scenes', () => {
    expect(isMapScene('2d')).toBe(true)
    expect(isMapScene('3d')).toBe(true)
    expect(isMapScene('satellite')).toBe(false)
  })

  it('uses the cropped guide position without borrowing a legacy model anchor', () => {
    const library = locationRepository.loadAll().find((location) => location.id === 'library')

    expect(getLocationMapPosition(library, '2d')).toEqual([(500 / 2140 - 0.02) / 0.94, (525 / 1020 - 0.19) / 0.69])
    expect(getLocationMapPosition(library, '3d')).toBeNull()
  })

  it('still reads both coordinate systems for legacy model locations', () => {
    const { mapPosition, worldPosition } = REPO_BUILDING_BY_ID.library
    const legacyLibrary = { mapPosition: { '2d': mapPosition, '3d': worldPosition } }

    expect(getLocationMapPosition(legacyLibrary, '2d')).toEqual([0.5, 300 / 595])
    expect(getLocationMapPosition(legacyLibrary, '3d')).toEqual([0, 3, -518.4])
  })

  it('projects route node ids to 2D points', () => {
    const points = getRouteMapPoints({ nodeIds: ['main-gate-entry', 'axis_plaza', 'library-entry'] }, '2d')

    expect(points).toEqual([[0.5, 509.25 / 595], [0.5, 462 / 595], [0.5, 329.25 / 595]])
  })

  it('omits a route when a node has no coordinates', () => {
    const original = campusRouteGraph.nodes.axis_plaza.mapPosition
    try {
      campusRouteGraph.nodes.axis_plaza.mapPosition = { '3d': [0, 4, -129.6] }
      expect(getRouteMapPoints({ nodeIds: ['main-gate-entry', 'axis_plaza'] }, '2d')).toBeNull()
    } finally {
      campusRouteGraph.nodes.axis_plaza.mapPosition = original
    }
  })
})

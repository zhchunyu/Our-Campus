import { describe, expect, it } from 'vitest'
import { locationRepository } from './locations.js'
import { campusRouteGraph, getEntryNodeId } from './routeGraph.js'
import { REPO_BUILDINGS } from './sharedRepoBuildings.js'

describe('campus model bindings', () => {
  it('maps all 30 legacy model buildings to their own connected entry nodes', () => {
    expect(REPO_BUILDINGS).toHaveLength(30)
    expect(REPO_BUILDINGS.filter((building) => building.modelAnchorId)).toHaveLength(15)
    for (const building of REPO_BUILDINGS) {
      if (building.modelAnchorId !== null) expect(building.modelAnchorId).toMatch(/^ANCHOR_.+/)
      const entry = getEntryNodeId(building.id)
      expect(entry).toBe(building.entryNodeId)
      expect(campusRouteGraph.nodes[entry]).toMatchObject({ kind: 'location-entry', locationId: building.id })
      const access = campusRouteGraph.edges.filter((edge) => edge.from === entry)
      expect(access).toHaveLength(1)
      expect(campusRouteGraph.nodes[access[0].to].kind).toBe('road-junction')
    }
  })

  it('binds only shared guide IDs to the legacy graph and leaves other places unbound', () => {
    const locations = locationRepository.loadAll()
    const sharedIds = new Set(['east-gate', 'library', 'teaching-a', 'canteen', 'gymnasium', 'hospital'])

    expect(locations).toHaveLength(73)
    expect(new Set(locations.map((location) => location.id)).size).toBe(73)
    expect(new Set(locations.filter((location) => getEntryNodeId(location.id)).map((location) => location.id))).toEqual(sharedIds)
    locations.forEach((location) => {
      expect(location.source).toBe('campus-guide')
      expect(location.modelAnchorId).toBeNull()
      expect(getEntryNodeId(location.id)).toBe(sharedIds.has(location.id) ? location.entryNodeId : null)
    })
  })

  it('uses GLB coordinates in metres for core locations', () => {
    expect(campusRouteGraph.nodes['library-entry'].position).toEqual([0, 3, -448.2])
    expect(campusRouteGraph.nodes['main-gate-entry'].position[0]).toBe(0)
    expect(campusRouteGraph.nodes['main-gate-entry'].position[1]).toBe(3)
    expect(campusRouteGraph.nodes['main-gate-entry'].position[2]).toBeCloseTo(-16.2)
    expect(campusRouteGraph.nodes['gymnasium-entry'].position).toEqual([-262.992, 3, -340.8])

    expect(Object.keys(campusRouteGraph.nodes)).toHaveLength(127)
    expect(campusRouteGraph.edges).toHaveLength(140)
  })
})

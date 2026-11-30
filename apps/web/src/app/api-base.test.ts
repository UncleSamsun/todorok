import { describe, expect, it } from 'vitest'
import { apiBasePath } from './api-base'

describe('apiBasePath', () => {
  it('keeps root builds on /api', () => {
    expect(apiBasePath('planner', '/')).toBe('/api/planner/v1')
  })
  it('places API calls under a deployment base path', () => {
    expect(apiBasePath('planner', '/todorok/')).toBe('/todorok/api/planner/v1')
    expect(apiBasePath('activity', '/todorok/')).toBe('/todorok/api/activity/v1')
    expect(apiBasePath('notification', '/todorok')).toBe('/todorok/api/notification/v1')
  })
  it('uses the Vite base by default', () => {
    expect(apiBasePath('activity')).toBe(`${import.meta.env.BASE_URL.replace(/\/+$/, '')}/api/activity/v1`)
  })
})

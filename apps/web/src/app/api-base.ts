export type ApiService = 'planner' | 'activity' | 'notification'

// API calls stay under the app's own base path (e.g. /todorok/api/...), so a
// shared host never needs root /api routes for this app.
export function apiBasePath(service: ApiService, base: string = import.meta.env.BASE_URL) {
  return `${base.replace(/\/+$/, '')}/api/${service}/v1`
}

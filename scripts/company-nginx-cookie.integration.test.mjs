import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { renderCompanyDeployment } from './render-company-deployment.mjs'

// The company web sits behind Traefik stripPrefix(/todorok). The planner still emits
// Path=/api/planner/v1/auth, so the rendered Nginx must publish the /todorok path.
test('company Nginx rewrites the refresh cookie path to the public /todorok prefix', async () => {
  const suffix = `${process.pid}-${Date.now()}`
  const network = `todorok-cookie-net-${suffix}`
  const stub = `todorok-cookie-planner-${suffix}`
  const web = `todorok-cookie-web-${suffix}`
  const docker = (...args) => {
    const result = spawnSync('docker', args, { encoding: 'utf8', timeout: 120_000 })
    assert.equal(result.status, 0, result.stderr || result.stdout)
    return result.stdout.trim()
  }
  const dir = await mkdtemp(path.join(os.tmpdir(), 'todorok-cookie-'))
  try {
    const images = Object.fromEntries(['planner', 'activity', 'notification', 'web', 'connect-init']
      .map(name => [name, `ghcr.io/unclesamsun/todorok-${name}@sha256:${'a'.repeat(64)}`]))
    const phases = await renderCompanyDeployment({ images, origin: 'https://ai.dfocus.net', release: 'cookie', dns: '127.0.0.11' })
    await writeFile(path.join(dir, 'web.conf'), phases.foundation.find(x => x.metadata.name === 'todorok-nginx').data['nginx.conf'])
    await writeFile(path.join(dir, 'planner.conf'), `events {}
http { server { listen 8081; location / {
  add_header Set-Cookie "todorok_refresh=stub; Path=/api/planner/v1/auth; Max-Age=60; Secure; HttpOnly; SameSite=Lax" always;
  default_type application/json; return 200 '{}';
} } }
`)
    docker('network', 'create', network)
    docker('run', '-d', '--name', stub, '--network', network, '--network-alias', 'planner-service',
      '--mount', `type=bind,src=${path.join(dir, 'planner.conf')},dst=/etc/nginx/nginx.conf,readonly`, 'nginx:1.28.0-alpine')
    docker('run', '-d', '--name', web, '--network', network, '--add-host', 'activity-service:127.0.0.1', '-p', '127.0.0.1::80',
      '--mount', `type=bind,src=${path.join(dir, 'web.conf')},dst=/etc/nginx/nginx.conf,readonly`, 'nginx:1.28.0-alpine')
    docker('exec', web, 'nginx', '-t')
    const address = docker('port', web, '80/tcp').split('\n')[0]
    for (const route of ['/api/planner/v1/auth/login', '/api/planner/v1/auth/refresh', '/api/planner/v1/auth/logout']) {
      let response
      for (let attempt = 0; attempt < 30; attempt++) {
        response = await fetch(`http://${address}${route}`, { method: 'POST' }).catch(() => null)
        if (response?.status === 200) break
        await new Promise(resolve => setTimeout(resolve, 500))
      }
      assert.equal(response?.status, 200, route)
      const cookie = response.headers.get('set-cookie')
      assert.match(cookie, /;\s*Path=\/todorok\/api\/planner\/v1\/auth;/, route)
    }
  } finally {
    spawnSync('docker', ['rm', '-f', web, stub], { encoding: 'utf8' })
    spawnSync('docker', ['network', 'rm', network], { encoding: 'utf8' })
    await rm(dir, { recursive: true, force: true })
  }
})

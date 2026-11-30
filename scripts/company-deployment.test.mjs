import assert from 'node:assert/strict'
import { access } from 'node:fs/promises'
import test from 'node:test'

test('domain and IP share routes, explicit login origins and server egress exclusion',async()=>{
  const {renderCompanyDeployment}=await import('./render-company-deployment.mjs')
  const images=Object.fromEntries(['planner','activity','notification','web','connect-init'].map(name=>[name,`ghcr.io/unclesamsun/todorok-${name}@sha256:${'a'.repeat(64)}`]))
  const result=await renderCompanyDeployment({images,origin:'https://ai.dfocus.net',aliases:['https://211.45.127.56'],release:'domain-20261014',dns:'10.43.0.10'})
  const planner=result.runtime.find(x=>x.kind==='Deployment'&&x.metadata.name==='planner-service')
  assert.equal(planner.spec.template.spec.containers[0].env.find(x=>x.name==='AUTH_ALLOWED_ORIGINS').value,'https://ai.dfocus.net,https://211.45.127.56')
  assert.ok(result.edge.find(x=>x.kind==='IngressRoute').spec.routes.every(x=>x.match.includes('ai.dfocus.net')&&x.match.includes('211.45.127.56')))
  assert.ok(JSON.stringify(result.foundation.find(x=>x.kind==='NetworkPolicy')).includes('211.45.127.56/32'))
  await assert.rejects(renderCompanyDeployment({images,origin:'https://ai.dfocus.net',aliases:['http://unsafe.example'],release:'domain-20261014',dns:'10.43.0.10'}),/HTTPS/)
})

test('company manifests isolate storage/network and pin application images without publishing secrets',async()=>{
  assert.ok(await access('scripts/render-company-deployment.mjs').then(()=>true,()=>false),'Company deployment renderer is not implemented')
  const { renderCompanyDeployment }=await import('./render-company-deployment.mjs')
  const images=Object.fromEntries(['planner','activity','notification','web','connect-init'].map(name=>[name,`ghcr.io/unclesamsun/todorok-${name}@sha256:${'a'.repeat(64)}`]))
  const result=await renderCompanyDeployment({images,origin:'https://server.example',release:'abc123def456',dns:'10.43.0.10'})
  const all=Object.values(result).flat()
  assert.equal(all.filter(x=>x.kind==='Namespace')[0].metadata.name,'todorok-test')
  assert.equal(all.some(x=>x.kind==='Secret'),false)
  for(const resource of all.filter(x=>x.kind!=='Namespace'))assert.equal(resource.metadata.namespace,'todorok-test')
  for(const resource of all.filter(x=>['StatefulSet','Deployment','Job'].includes(x.kind))){
    const pod=resource.spec.template.spec
    assert.equal(pod.automountServiceAccountToken,false)
    assert.equal(pod.hostNetwork,undefined)
    assert.ok(pod.containers.every(c=>c.ports?.every(p=>!p.hostPort)??true))
  }
  assert.ok(all.filter(x=>x.kind==='Service').every(x=>x.spec.type==='ClusterIP'))
  assert.ok(all.some(x=>x.kind==='NetworkPolicy'))
  const nginx=result.foundation.find(x=>x.metadata.name==='todorok-nginx').data['nginx.conf']
  assert.ok(nginx.includes('notification-service.todorok-test.svc.cluster.local:8083 resolve'))
  const kafka=result.infra.find(x=>x.kind==='StatefulSet'&&x.metadata.name==='kafka')
  assert.equal(kafka.spec.template.spec.containers[0].env.find(x=>x.name==='KAFKA_CONTROLLER_QUORUM_VOTERS').value,'1@127.0.0.1:9093')
  const web=result.runtime.find(x=>x.kind==='Deployment'&&x.metadata.name==='web').spec.template.spec.containers[0]
  assert.equal(web.resources.requests.memory,'32Mi')
  assert.equal(result.runtime.filter(x=>x.kind==='Deployment').length,4)
  assert.ok(result.edge.find(x=>x.kind==='IngressRoute').spec.routes.some(x=>x.match.includes('/todorok/')))
  assert.ok(result.jobs.some(x=>x.metadata.name.startsWith('planner-migration-')))
  await assert.rejects(renderCompanyDeployment({images:{...images,planner:'ghcr.io/unclesamsun/todorok-planner:latest'},origin:'https://server.example',release:'abc123',dns:'10.43.0.10'}),/digest/)
})

test('public routes stay under /todorok and the refresh cookie follows that prefix',async()=>{
  const {renderCompanyDeployment}=await import('./render-company-deployment.mjs')
  const images=Object.fromEntries(['planner','activity','notification','web','connect-init'].map(name=>[name,`ghcr.io/unclesamsun/todorok-${name}@sha256:${'a'.repeat(64)}`]))
  const result=await renderCompanyDeployment({images,origin:'https://ai.dfocus.net',aliases:['https://211.45.127.56'],release:'subpath-api',dns:'10.43.0.10'})
  const routes=result.edge.find(x=>x.kind==='IngressRoute').spec.routes
  assert.equal(routes.length,1)
  for(const route of routes){
    assert.doesNotMatch(route.match,/PathPrefix\(`\/api/)
    assert.match(route.match,/PathPrefix\(`\/todorok\/`\)/)
    assert.deepEqual(route.middlewares.map(x=>x.name),['todorok-slash','todorok-strip'])
  }
  assert.deepEqual(result.edge.find(x=>x.metadata.name==='todorok-strip').spec.stripPrefix.prefixes,['/todorok'])
  const nginx=result.foundation.find(x=>x.metadata.name==='todorok-nginx').data['nginx.conf']
  const planner=nginx.split('proxy_pass http://planner_backend;').length-1
  assert.ok(planner>=2)
  assert.equal(nginx.split('proxy_cookie_path /api/planner/v1/auth /todorok/api/planner/v1/auth;').length-1,planner)
})

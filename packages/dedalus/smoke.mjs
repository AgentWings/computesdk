// One opt-in, billable, end-to-end test against the built provider.
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { compute } from 'computesdk'
import Dedalus, { NotFoundError } from 'dedalus'
import { dedalus as dedalusProvider } from './dist/index.mjs'

const client = compute({ provider: dedalusProvider() })
const dedalus = new Dedalus()
const start = Date.now()
const pass = step => console.log(`PASS ${step} (${Date.now() - start} ms elapsed)`)
const before = await client.instances.list()
pass('authenticated list')
const vm = await client.instances.create({ sizeClass: 'xs' })
const id = vm.instanceId
assert.ok(id && !before.some(item => item.instanceId === id), 'Expected a new machine ID')
try {
  assert.equal(vm.provider, 'dedalus')
  assert.equal((await vm.getInfo()).status, 'running')
  pass('routed create and readiness')
  const attached = await client.instances.getById(id)
  assert.equal(attached?.instanceId, id)
  assert.ok((await client.instances.list()).some(item => item.instanceId === id))
  pass('lookup and list')
  const result = await attached.runCommand('sudo -n id -u && pwd && printf "%s" "$MESSAGE"', {
    cwd: '/tmp', env: { MESSAGE: 'ComputeSDK $HOME' },
  })
  assert.equal(result.exitCode, 0)
  assert.equal(result.stdout.trim(), '0\n/tmp\nComputeSDK $HOME')
  pass('sudo, cwd and env')
  const failure = await vm.runCommand('echo expected >&2; exit 17')
  assert.equal(failure.exitCode, 17)
  assert.equal(failure.stderr.trim(), 'expected')
  pass('nonzero exit and stderr')
  const timedOut = await vm.runCommand('sleep 5', { timeout: 250 })
  assert.equal(timedOut.exitCode, 124)
  pass('command timeout')
  const path = '/root/compute sdk.txt'
  await vm.filesystem.writeFile(path, 'before sleep')
  assert.equal(await vm.filesystem.readFile(path), 'before sleep')
  pass('filesystem')
  await vm.pause()
  assert.equal((await vm.getInfo()).status, 'stopped')
  pass('paused')
  await vm.resume()
  assert.equal(await vm.filesystem.readFile(path), 'before sleep')
  pass('resumed with persistent file')
  const [https, wss] = await Promise.all([
    vm.getUrl({ port: 3000 }), vm.getUrl({ port: 3000, protocol: 'wss' }),
  ])
  const { items } = await dedalus.machines.ports.list({ machine_id: id })
  assert.equal(items.length, 1)
  const [port] = items
  assert.equal(port.port, 3000)
  assert.equal(port.visibility, 'private')
  const app = new URL(port.application_url)
  assert.equal(app.protocol, 'https:')
  assert.equal(https, app.href)
  app.protocol = 'wss:'
  assert.equal(wss, app.href)
  assert.equal(await vm.getUrl({ port: 3000 }), https)
  pass('private HTTPS and WSS application URLs and reuse')
} finally {
  await vm.destroy()
  // getById hides a Machine as soon as deletion is requested. Check actual teardown.
  const signal = AbortSignal.timeout(60_000)
  for (;;) {
    try {
      const { status } = await dedalus.machines.retrieve({ machine_id: id }, { signal })
      if (status.phase === 'destroyed') break
    } catch (error) {
      if (error instanceof NotFoundError) break
      throw error
    }
    await delay(1000, undefined, { signal })
  }
  assert.equal(await client.instances.getById(id), null, `Check cleanup of ${id}`)
  pass('destroy and verify')
}

import { afterEach, describe, expect, it, vi } from 'vitest'
import { compute } from 'computesdk'
import { runProviderTestSuite } from '@computesdk/test-utils'
import { dedalus } from '../index'

runProviderTestSuite({
  name: 'dedalus',
  provider: dedalus(),
  supportsFilesystem: true,
  supportsPauseResume: true,
  supportsGetUrl: true,
  failFastOnCreateError: true,
  skipIntegration: process.env.RUN_INTEGRATION !== '1' || !process.env.DEDALUS_API_KEY,
})

const machine_id = '017f22e2-79b0-7cc3-98c4-dc0c0c07398f'
const root = '/v1/machines'
const path = root + '/' + machine_id
const running = { machine_id, status: { phase: 'running', last_transition_at: '2026-01-01T00:00:00Z' } }
const provider = () => dedalus({ apiKey: 'test-only' })

function multiProviderClient() {
  const create = vi.fn().mockResolvedValue({ instanceId: 'fallback-id', provider: 'backup' })
  const backup = { name: 'backup', instances: { create, getById: vi.fn(), destroy: vi.fn() } }
  const client = compute({ providers: [provider(), backup], providerStrategy: 'priority', fallbackOnError: true })
  return { client, create }
}

// Exercise the real SDK's serialization, routing and pagination without a network.
function mockApi(...responses: unknown[]) {
  const requests: { method: string, path: string, body?: unknown, idempotencyKey: string | null }[] = []
  vi.stubGlobal('fetch', async (input: string, init: RequestInit) => {
    const url = new URL(input)
    requests.push({
      method: init.method ?? 'GET', path: url.pathname + url.search,
      body: init.body ? JSON.parse(String(init.body)) : undefined,
      idempotencyKey: new Headers(init.headers).get('Idempotency-Key'),
    })
    const next = responses.shift()
    if (next === undefined) return Response.json({ message: 'Unexpected request' }, { status: 400 })
    return next instanceof Response ? next : Response.json(next)
  })
  return requests
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('Dedalus API adapter', () => {
  it('routes a standard size to Dedalus and reports command results', async () => {
    const calls = mockApi({ machine_id }, running, running,
      { execution_id: 'job', status: 'queued', retry_after_ms: 1 },
      { status: 'failed', exit_code: 17 }, { stdout: 'hello', stderr: 'error' }, {})
    const client = compute({ provider: provider() })
    const vm = await client.instances.create({ sizeClass: 'md', envs: { A: 'one' } })
    expect(vm.provider).toBe('dedalus')
    expect(calls[0].body).toEqual({ vcpu: 2, memory_mib: 4096, storage_gib: 10, autosleep: '300s' })
    expect(await vm.getInfo()).toMatchObject({ id: machine_id, status: 'running' })
    const command = 'echo "$A" && exit 17'
    const result = await vm.runCommand(command, { cwd: '/tmp', env: { A: '$HOME' }, timeout: 8000 })
    expect(calls[3].body).toEqual({ command: ['/bin/bash', '-c', command], cwd: '/tmp', env: { A: '$HOME' }, timeout_ms: 8000 })
    expect(calls[5].path).toBe(path + '/executions/job/output')
    expect(result).toMatchObject({ stdout: 'hello', stderr: 'error', exitCode: 17 })
    await vm.destroy()
    expect(calls[6]).toMatchObject({ method: 'DELETE', path })
  })

  it('only tries the next provider for unpinned creates after a billing rejection', async () => {
    const denied = () => Response.json({ message: 'credit unavailable' }, { status: 402 })
    const calls = mockApi(denied(), denied(), denied())
    const { client, create } = multiProviderClient()
    await expect(client.instances.create({ provider: 'dedalus' })).rejects.toMatchObject({ status: 402 })
    await expect(client.instances.create({ sizeClass: 'sm' })).rejects.toMatchObject({ status: 402 })
    expect(create).not.toHaveBeenCalled()
    expect((await client.instances.create()).provider).toBe('backup')
    expect(create).toHaveBeenCalledOnce()
    expect(calls.map(c => c.method)).toEqual(['POST', 'POST', 'POST'])
  })

  it('lets the SDK retry a transient create with the same idempotency key', async () => {
    const busy = Response.json({ error_code: 'DEPENDENCY_UNAVAILABLE', retryable: true },
      { status: 503, headers: { 'retry-after-ms': '1' } })
    const calls = mockApi(busy, { machine_id }, running)
    const { client, create } = multiProviderClient()
    const vm = await client.instances.create({ templateId: 'img-test' })
    expect(vm.instanceId).toBe(machine_id)
    expect(calls[0].idempotencyKey).toBeTruthy()
    expect(calls[0].body).toMatchObject({ image_id: 'img-test' })
    expect(calls[1]).toEqual(calls[0])
    expect(create).not.toHaveBeenCalled()
  })

  it.each([
    ['truncated JSON', new Response('{"machine_id":', { status: 202, headers: { 'Content-Type': 'application/json' } })],
    ['empty body', new Response(null, { status: 204 })],
    ['missing ID', Response.json({ phase: 'accepted' }, { status: 202 })],
    ['unexpected redirect', new Response(null, { status: 303 })],
    ['request timeout', Response.json({}, { status: 408, headers: { 'x-should-retry': 'false' } })],
    ['lost response', Response.json({}, { status: 503, headers: { 'x-should-retry': 'false' } })],
  ])('does not start another VM after an ambiguous create (%s)', async (_, response) => {
    const calls = mockApi(response)
    const { client, create } = multiProviderClient()
    await expect(client.instances.create()).rejects.toMatchObject({ fallback: false })
    expect(create).not.toHaveBeenCalled()
    expect(calls).toHaveLength(1)
  })

  it('propagates timeouts and refuses partial output from the filesystem fallback', async () => {
    mockApi(running, { status: 'queued', execution_id: 'slow', retry_after_ms: 1 },
      { status: 'failed', error_code: 'EXECUTION_TIMED_OUT', execution_id: 'slow' },
      { status: 'succeeded', exit_code: 0, execution_id: 'job' }, { stdout_truncated: true })
    const vm = await provider().instances.getById(machine_id)
    expect((await vm!.runCommand('sleep 10', { timeout: 100 })).exitCode).toBe(124)
    await expect(vm!.filesystem.readFile('/tmp/file')).rejects.toThrow('truncated')
  })

  it('only tries the next provider after a failed boot if cleanup succeeds', async () => {
    const failed = { status: { phase: 'failed' } }
    const calls = mockApi({ machine_id }, failed, Response.json({}, { status: 403 }),
      { machine_id }, failed, { desired_state: 'destroyed' })
    const { client, create } = multiProviderClient()
    await expect(client.instances.create()).rejects.toMatchObject({ fallback: false })
    expect(create).not.toHaveBeenCalled()
    expect((await client.instances.create()).provider).toBe('backup')
    expect(create).toHaveBeenCalledOnce()
    expect(calls.map(c => c.method)).toEqual(['POST', 'GET', 'DELETE', 'POST', 'GET', 'DELETE'])
  })

  it('waits for sleep and wake, and requests only a private URL by default', async () => {
    const port = { port: 3000, visibility: 'private', url: 'https://port.example.org/abc', application_url: 'https://abc.example.org' }
    const calls = mockApi(running, {}, { status: { phase: 'sleeping' } }, {}, running,
      { items: [] }, port, { items: [port] }, { items: [port] })
    const vm = await provider().instances.getById(machine_id)
    await vm!.pause!()
    await vm!.resume!()
    expect(calls.map(c => c.path)).toEqual([path, path + '/sleep', path, path + '/wake', path])
    expect(await vm!.getUrl({ port: 3000 })).toBe('https://abc.example.org/')
    expect(calls[6].body).toEqual({ port: 3000, visibility: 'private' })
    expect(await vm!.getUrl({ port: 3000, protocol: 'wss' })).toBe('wss://abc.example.org/')
    await expect(vm!.getUrl({ port: 3000, public: true })).rejects.toThrow('visibility')
  })

  it('reuses a port published concurrently without changing its visibility', async () => {
    const conflict = () => Response.json({ error_code: 'PORT_ALREADY_PUBLISHED', details: { port_id: 'port-abc' } },
      { status: 409, headers: { 'x-should-retry': 'false' } })
    const port = { port: 3000, visibility: 'private', application_url: 'https://abc.example.org' }
    const calls = mockApi(running, { items: [] }, conflict(), port, { items: [] }, conflict(), port)
    const vm = await provider().instances.getById(machine_id)
    expect(await vm!.getUrl({ port: 3000 })).toBe('https://abc.example.org/')
    expect(calls[3]).toMatchObject({ method: 'GET', path: path + '/ports/port-abc' })
    await expect(vm!.getUrl({ port: 3000, public: true })).rejects.toThrow('visibility')
  })

  it('does not substitute a browser link or mask other port conflicts', async () => {
    mockApi(running, { items: [{ port: 3000, visibility: 'private', url: 'https://port.example.org/abc' }] },
      { items: [] }, Response.json({ error_code: 'INVALID_STATE' }, { status: 409, headers: { 'x-should-retry': 'false' } }))
    const vm = await provider().instances.getById(machine_id)
    await expect(vm!.getUrl({ port: 3000 })).rejects.toThrow('application URL')
    await expect(vm!.getUrl({ port: 3000 })).rejects.toMatchObject({ status: 409 })
  })

  it('paginates, handles missing machines and surfaces authorization failures', async () => {
    const calls = mockApi({ items: [running], next_cursor: 'next' }, { items: [{ machine_id: 'other' }] },
      Response.json({}, { status: 404 }), Response.json({}, { status: 403 }))
    const p = provider()
    expect((await p.instances.list()).map(vm => vm.instanceId)).toEqual([machine_id, 'other'])
    expect(calls[1].path).toBe(root + '?cursor=next')
    expect(await p.instances.getById(machine_id)).toBeNull()
    await expect(p.instances.getById(machine_id)).rejects.toMatchObject({ status: 403 })
  })

  it('rejects missing credentials and unsupported operations before provisioning', async () => {
    const calls = mockApi()
    vi.stubEnv('DEDALUS_API_KEY', '')
    await expect(dedalus().instances.create()).rejects.toThrow('DEDALUS_API_KEY')
    await expect(provider().instances.create({ snapshotId: 'snapshot' })).rejects.toThrow('snapshots')
    await expect(provider().instances.create({ egress: 'deny-all' })).rejects.toThrow('egress')
    expect(calls).toHaveLength(0)
  })
})

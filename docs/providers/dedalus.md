# Dedalus Machines

Run commands on a persistent Linux VM. Set [`DEDALUS_API_KEY`](https://www.dedaluslabs.ai/dashboard/api-keys)
on your server.

```sh
npm install computesdk @computesdk/dedalus dedalus
```

## Sleep and wake

Use `vm.instanceId` as `machine_id` in the [Dedalus SDK](https://docs.dedaluslabs.ai/sdk/dcs/typescript).

```typescript
import { compute } from 'computesdk'
import { dedalus as dedalusProvider } from '@computesdk/dedalus'
import Dedalus from 'dedalus'

const client = compute({ provider: dedalusProvider() })
const dedalus = new Dedalus()
const vm = await client.instances.create({ sizeClass: 'sm' })
try {
  if (!vm.pause || !vm.resume) throw new Error('Provider does not support sleep and wake')
  await vm.filesystem.writeFile('/root/task.txt', 'ready')
  await vm.pause()
  const { status } = await dedalus.machines.retrieve({ machine_id: vm.instanceId })
  console.log(status.phase) // sleeping
  await vm.resume()
  console.log(await vm.filesystem.readFile('/root/task.txt')) // ready
} finally {
  await vm.destroy()
}
```

Sleep stops processes. Files on the root disk persist. Files in `/tmp` do not.

## Optional fallback

Pass a configured provider to try after Dedalus.

```typescript
import { compute, type Provider } from 'computesdk'
import { dedalus } from '@computesdk/dedalus'

export function createClient(fallbackProvider: Provider) {
  return compute({ providers: [dedalus(), fallbackProvider], fallbackOnError: true })
}
```

[Fallback](../reference/compute.md#fallbackonerror) applies only to `instances.create()`.
Specifying `provider`, `sizeClass` or a required region disables it.
Routing stops if creation is uncertain or cleanup fails.

## Machine options

- The adapter defaults to 1 vCPU, 1 GiB RAM, 10 GiB storage and five minutes
  before idle sleep. Set `storageGiB` and `autosleep` on the provider.
- At creation, use `sizeClass` or set `vcpus` and `memoryMiB`. Pass a ready image ID
  as `templateId`. Snapshots, volume mounts and native egress rules are unsupported.
- Commands run as root in `/root`. The default timeout is 300,000 ms. Timed-out
  commands return exit code 124. [Truncated output](https://docs.dedaluslabs.ai/dcs/dm/executions)
  raises an error, including for file reads.
- `getUrl({ port: 3000 })` returns a private [application URL](https://docs.dedaluslabs.ai/dcs/dm/ports).
  Send the `X-Dedalus-API-Key` header from your server. Use `protocol: 'wss'` for WebSockets.
- For creation timestamps, use `client.instances.list()`. Reattached handles
  report the last lifecycle transition as `createdAt`.

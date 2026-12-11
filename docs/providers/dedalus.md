# Dedalus Machines

Set `DEDALUS_API_KEY` on your server using a key from the
[Dedalus dashboard](https://www.dedaluslabs.ai/dashboard/api-keys).
The adapter uses the [Dedalus TypeScript SDK](https://docs.dedaluslabs.ai/sdk/dcs/typescript)
to call `https://dcs.dedaluslabs.ai` directly. Hosted Sandbox Router availability is managed separately.

## Keep a file across sleep and wake

Install `computesdk` and `@computesdk/dedalus`. This example also imports
`dedalus` to read the Machine's lifecycle phase using the same API key.
Pass `vm.instanceId` directly as `machine_id`.

```sh
npm install computesdk @computesdk/dedalus dedalus
```

```typescript
import { compute } from 'computesdk'
import { dedalus } from '@computesdk/dedalus'
import Dedalus from 'dedalus'

const client = compute({ provider: dedalus() })
const dcs = new Dedalus()
const vm = await client.instances.create({ sizeClass: 'sm' })
try {
  if (!vm.pause || !vm.resume) throw new Error('Provider does not support sleep and wake')
  await vm.filesystem.writeFile('/root/task.txt', 'ready')
  await vm.pause()
  const { status } = await dcs.machines.retrieve({ machine_id: vm.instanceId })
  console.log(status.phase) // sleeping
  await vm.resume()
  console.log(await vm.filesystem.readFile('/root/task.txt')) // ready
} finally {
  await vm.destroy()
}
```

With multiple providers, pass `provider: 'dedalus'` to `client.instances.create()`
to pin a request. For unpinned requests without a standard size, ComputeSDK can
try another provider after a rejection. An uncertain create outcome or failed
cleanup stops routing to avoid starting a second billable VM.

## Behavior

- The adapter defaults to 1 vCPU, 1 GiB RAM and 10 GiB persistent storage. Use `sizeClass`
  or `vcpus` and `memoryMiB`. Account quotas apply. Use `storageGiB` on the provider.
- `runCommand` uses Bash as root in `/root`. The default command timeout is
  300,000 ms. Use `cwd`, `env` and `timeout` per command. A timeout returns exit
  code 124. [Execution output](https://docs.dedaluslabs.ai/dcs/dm/executions)
  is capped at 64 KiB per stream. Truncation raises an error, including for
  shell-based file reads that exceed the limit after base64 encoding.
- Sleep stops processes. Keep work on the root disk outside temporary mounts.
  Storage charges can continue during sleep. Destroy completed machines.
- Use `client.instances.list()` for creation timestamps. On a handle reattached
  by ID, `getInfo().createdAt` approximates creation with the last lifecycle
  transition, which changes on sleep and wake.
- `getUrl({ port: 3000 })` returns the [application URL](https://docs.dedaluslabs.ai/dcs/dm/ports)
  for HTTPS clients. Use `protocol: 'wss'` for WebSockets. Private ports require
  an organization API key in the `X-Dedalus-API-Key` header. Keep the key on
  your server. Use `public: true` only for a service anyone may access.
  The adapter rejects a visibility mismatch on an existing port.
- A ready custom image ID can be supplied as `templateId`. Snapshot restore,
  separate volume mounts and native egress rules are unsupported.

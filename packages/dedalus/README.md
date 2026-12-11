# @computesdk/dedalus

Run commands on persistent Linux VMs with ComputeSDK and the official
[Dedalus TypeScript SDK](https://docs.dedaluslabs.ai/sdk/dcs/typescript).
Create a [Dedalus API key](https://www.dedaluslabs.ai/dashboard/api-keys)
for an organization with Machines access and compute credit. Set
`DEDALUS_API_KEY` in your Node.js process.

```sh
npm install computesdk @computesdk/dedalus
```

```typescript
import { compute } from 'computesdk'
import { dedalus } from '@computesdk/dedalus'

const client = compute({ provider: dedalus() })
const vm = await client.instances.create({ sizeClass: 'xs' })
try {
  const { stdout, stderr, exitCode } = await vm.runCommand('uname -s && whoami')
  if (exitCode !== 0) throw new Error(`Command exited with ${exitCode}: ${stderr}`)
  console.log(stdout)
} finally {
  await vm.destroy()
}
```

The adapter defaults to 1 vCPU, 1024 MiB RAM, 10 GiB storage and a five-minute
idle window. Set `storageGiB`, `autosleep` or `apiKey` in `dedalus({ ... })`.
Pass a standard `sizeClass` or set `vcpus` and `memoryMiB` at creation.
Use `templateId` for a ready Dedalus image ID.

Commands run as root. Keep control-plane credentials on the caller. Values passed
through `envs` are sent with commands on the original handle and are readable by
guest code. Pass them again as command `env` after reattaching.

`pause()` sleeps the VM and stops compute billing. Storage above your plan's
allowance remains billable. `resume()` restores the root disk, excluding
temporary mounts such as `/tmp`. Restart processes after waking.

`getUrl({ port: 3000 })` returns the private [application URL](https://docs.dedaluslabs.ai/dcs/dm/ports).
Send the organization's API key in the `X-Dedalus-API-Key` request header from
your server. Keep it out of client-side code and URLs.

## Contributor checks

From the workspace root, after building, run `pnpm --filter @computesdk/dedalus test`.
For a billed check using one disposable VM, set `DEDALUS_API_KEY` and run
`node packages/dedalus/smoke.mjs`. The script requests a private port and
destroys the machine in a finally block. Setting `RUN_INTEGRATION=1` with the
key enables the larger live conformance suite, which creates multiple machines.

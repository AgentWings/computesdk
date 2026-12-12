# @computesdk/dedalus

Run commands on a persistent Linux VM. Set [`DEDALUS_API_KEY`](https://www.dedaluslabs.ai/dashboard/api-keys)
on your server.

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

`pause()` stops processes. Files on the root disk survive `resume()`.
Storage charges can continue during sleep.

Keep API keys on the server. Guest commands can read `envs` on the original
handle. After reconnecting, pass `env` per command.

See the [provider guide](https://github.com/computesdk/computesdk/blob/main/docs/providers/dedalus.md)
for configuration, private ports and optional fallback.

## Contributor checks

After building, run `pnpm --filter @computesdk/dedalus test`.
With `DEDALUS_API_KEY` set, `node packages/dedalus/smoke.mjs` creates and
deletes one billable Machine. `RUN_INTEGRATION=1` enables the larger live suite.

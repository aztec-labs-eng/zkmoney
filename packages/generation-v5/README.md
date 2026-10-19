# @obsidion/generation-v5

The Aztec v5 source generation: wallet code built for Aztec 5.2.0 that the v6 web wallet loads to read and refund a frozen v5 deployment. See [metadata migration](../../docs/state-migration/metadata-migration.md#source-proof-systems).

## Build

1. Install the v5 toolchain: `aztec-up install 5.2.0`.
2. Run `pnpm --filter @obsidion/generation-v5 build:bundle`.

The build checks out the wallet commit in `source.json` at `.source/`, builds it with the v5 toolchain, and writes the bundle and its manifest to `dist/`. Set `GENERATION_V5_SOURCE` to build in another checkout of that commit, and `AZTEC_V5_HOME` to use a toolchain outside `~/.aztec/versions/5.2.0`.

To move the pin, change `walletCommit` to a v5 commit and rebuild. The adapter in `adapter/` compiles against that commit's packages, and the build typechecks it there.

## Pin

`pin.json` names the sha256 of the bundle's `manifest.json`. The manifest holds the sha256 of every bundle file, so the pin fixes the whole bundle. The build prints the digest.

- After a change to an input of the bundle, rebuild and set `manifestSha256` to the printed digest. The bundle CI fails until the pin matches its build.
- `pnpm --filter @obsidion/generation-v5 check:bundle` checks `dist/` against the pin.
- The web wallet build serves only a pinned bundle when `REQUIRE_SOURCE_GENERATIONS=true`. A local build serves an unpinned bundle with a warning.

## Publication

A push to `next` that changes the bundle publishes it to the `source-generations` release as `generation-v5-<manifest sha256>.tar.zst`. The CI never replaces a published bundle. The deploys run `fetch:bundle` to download the pinned bundle, and build it only when the release has none.

`manifest.json` records `protocol`, the `SOURCE_GENERATION_PROTOCOL` that the bundle speaks. The web wallet refuses a bundle of another protocol. Change the constant in `packages/core/src/types/sourceGeneration.ts` on any boundary change that a built bundle cannot serve.

## Recover a retired resolver sender

A retired version's profile can set `oxide.resolverL2Address` or an asset's `resolverL2Address`. The value is the resolver's L2 sender for that portal. The v5 bundle registers this sender without reading the live operator registry. Profiles without this field retain registry discovery.

Use the operator artifacts from the retired deployment, not the current operator revision. Confirm the environment, source rollup, and portal against the deployment selection and receipt. Read the sender from that deployment's `watcher-account.json`:

```shell
jq -er '.account | select(test("^0x[0-9a-fA-F]{64}$"))' watcher-account.json
```

If the deployment retained `operator-entry.json`, read the same value from its recorded entry:

```shell
jq -er '.entry.l2Address | select(test("^0x[0-9a-fA-F]{64}$"))' operator-entry.json
```

Publish the value on the retired version's matching portal pin. Copy it to the matching asset pin if both pins name that portal. Do not substitute the current resolver's sender. Historical Oxide manifests do not contain this sender, so the manifest alone cannot supply it.

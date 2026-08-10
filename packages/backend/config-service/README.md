# config-service

Public, versioned wallet configuration — a served `.env` for the zkmoney backend and the mobile/web wallets. One JSON document per **profile** (`profiles/<profileId>.json`); the filename is an opaque profile id, so `testnet.json`, `mainnet.json`, and an ephemeral stack's `a3f9c2e1.json` coexist in one bucket and resolve identically. In staging/prod the documents are static objects behind S3 + CloudFront (`iac/modules/config-service`); in dev/sandbox `src/serve.ts` serves the same documents locally — clients cannot tell the difference.

A value belongs in a profile only if it is **profile-anchored**: it differentiates by network and/or by version (contracts, rollup, or an endpoint that moves because a dependency bumped). Constants, secrets, operational tuning, and security anchors (`expectedGitSha`, class ids, test-mode gates) stay baked in the binary — serving those authoritatively would let whoever writes the bucket disable the wallet's own validation. Oxide-owned values are referenced by pointer (`bands.<id>.oxide.manifestUrl`), never copied.

## Document shape (schemaVersion 1)

See `src/schema.ts` — it is the single normative definition. Structural rules it enforces:

- **Omit, never empty-string.** Absent = key absent; `""` fails validation everywhere.
- **`network` is a closed enum** (`sandbox|testnet|mainnet`) inside the body, pinned to `l1ChainId`. An ephemeral env is a new *profile* on an existing *network* — preview envs cannot side-step mainnet fail-closed logic.
- **`canonical` is a top-level pointer** into `bands`: cutover is one atomic field edit, and two canonicals are unrepresentable. A band removed from `bands` is retired.
- **`shared` never contains `l2`** — every L2 contract is deployed per band. `bands.<id>.l2` is exactly the set obsidion deploys; `artifactHashes` is a parallel map (key sets legitimately differ).
- **`class` fails closed.** `production|staging|ephemeral`; a consumer treats missing/unknown as `ephemeral`, which no release allow-list accepts. Ephemeral profiles require `expiresAt`; non-ephemeral profiles require https everywhere.
- **`pins` is advisory** — clients compare against their baked copy and warn on drift, never adopt.

The committed documents omit `publishedAt` freshness and `gitSha`; the publish CLI stamps both at upload time.

## Commands

```shell
pnpm start                     # dev server (localhost:8083): /health, /profiles/<id>.json, /oxide/sandbox.json
pnpm validate [paths…]         # strict-validate profile documents (defaults to profiles/)
pnpm test                      # vitest suite (schema rules, real server boot, client, publish plan)
pnpm publish:profile -- --profile profiles/testnet.json --target staging [--dry-run] [--no-stamp]
pnpm publish:profile -- --profile profiles/testnet.json --bucket <b> [--distribution <id>]
```

`CONFIG_SERVICE_PROFILES_DIR` points the dev server at generated documents (sandbox launchers). `--target` resolves bucket/distribution from the target's published SSM facts (`targets/<target>.json` + `src/facts.ts`) — the same invocation works from a workflow, a workstation, or a runner, and is never fed env vars. Explicit `--bucket`/`--distribution` override for ad-hoc use.

## Address-registry migration

`deployed-contracts.json` is temporarily an internal **deployment ledger**, not the desired public
client API. `pnpm reconcile:profile` projects a selected ledger version + network into one existing
profile band, rejecting empty or malformed legacy slots, before the normal validate/publish steps:

```sh
pnpm reconcile:profile -- --profile profiles/testnet.json --ledger ../address-registry/deployed-contracts.json --version 0.0.3 --network testnet --band v5 --out /tmp/testnet.json
pnpm validate /tmp/testnet.json
```

`pnpm reconcile:target` (what `deployctl config reconcile` calls) is the target-level form: profile
and band come from the target's `config` section in `targets/<target>.json`, the ledger is the
committed one, and the slot defaults to the checkout's `CONTRACT_SERVICE_VERSION`. `--plan` prints
the leaf-level change set, the default writes `profiles/<profileId>.json` as a reviewable git edit,
and `--publish` additionally pushes the document live (the only mode needing AWS credentials):

```sh
pnpm reconcile:target -- --target staging [--plan|--publish] [--slot <v>] [--band <b>]
```

The reconciler copies L2 addresses and artifact hashes. It updates L1 values only when that
specific ledger version records complete L1 values for the selected network; older root-level L1
entries are deliberately ignored because they are not band-specific. It preserves the profile's
Oxide manifest pointer and service settings, and never publishes. Once all readers
use profile URLs, the public address-registry endpoint can retire while an internal deployment
ledger remains available for deploy recovery.

## Consuming

`src/client.ts` — `fetchConfigProfile(profileUrl, { allowedClasses })` then `resolveBand(profile)`. Baked build config shrinks to `{profileUrl, band?}`. Release builds pass an explicit class allow-list; a 404 or expired profile is fatal by design (a torn-down env must fail loudly, not degrade to silently-stale cached config).

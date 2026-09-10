# Versioned contract artifacts

Every oxide roll and every wallet release that recompiles a Noir contract changes that contract's class id, and some change its call signature. A wallet bundles one artifact per contract, the one its pinned sources compile, so a retired deployment or an older paylink escrow cannot be registered in the PXE at all, and the retired lanes (migration, SIPA discovery on a retired portal, claim and refund of an older link) fail. This page describes the layer that keeps them working: committed artifacts per class id, loaded on demand, behind adapters selected by interface id.

## Vocabulary

- **Class id** identifies compiled code. It is a pure function of the artifact; the wallet checks a declared class against a vendored file without a node read.
- **Interface id** names one call-compatible API shape, e.g. `oxide-token-v1`, `paylink-direct-v3`. The vocabulary lives in `CURRENT_INTERFACE_IDS` and `SUPPORTED_INTERFACE_IDS` in `@obsidion/core/constants` and is shared with oxide's manifest and our config profile. `CURRENT` is what this build's own compile implements and what it stamps on anything it publishes; `SUPPORTED` is every id the build has an adapter for.
- **Family** groups the versions of one contract: `oxideToken`, `sipaBroadcaster`, `paylinkDirect`, `paylinkEmail`, `claimFpc`.

## Where a deployment declares its versions

The wallet never infers a version from a git sha.

- **Oxide manifest.** Each `deployments[]` entry carries a `contracts` block keyed by tuple field, `{ l2Token: { classId, interfaceId }, l2SipaBroadcaster: { classId, interfaceId } }`, parsed onto `OxideEnvTuple.contracts`. An entry without the block is unsupported for retired-lane calls. The sandbox deploy writes the block itself; staging and production depend on oxide publishing it.
- **Config profile.** Each version's L2 contract entry may carry `meta.interfaceId` beside the `classId` it already carries. The deploy stamps it from `CURRENT_INTERFACE_IDS`; `contractVersions(profile)` in `@obsidion/config-client` lists every version's classes.
- **Paylinks.** A link carries its escrow interface id in the inline codec (key 12; key 11 is the config profile version). The persisted row keeps the link, so a refund re-parses it. A link without the field is one an earlier build minted: the claimer tries every known escrow version newest first and takes the first whose derived escrow is initialized on chain, falling back to the current compile for a deposit that has not mined yet.

## The artifact store

`packages/contracts/src/artifacts/vendored/versions.json` lists every retired version: its class id, family, interface id, and where the source lives (submodule, commit, package, artifact file name), plus the toolchain release and compile flags. The source is a submodule path such as `vendor/oxide`, or `.` for this repository's own history (retired paylink escrows and ClaimFPC). Nothing compiled is committed. `scripts/build_vendored_artifacts.mjs`, run at the end of `pnpm build-contracts`, checks the source out at that commit in a throwaway worktree (for `.`, with the submodules that commit pinned checked out beneath it, since our contracts depend on oxide's by path), compiles the package, verifies the result's class id equals the entry's, and writes it under `packages/contracts/src/artifacts/target/vendored-<package>-<sha8>/`. That directory is gitignored, cached per entry by the Noir package cache (`.github/scripts/noir-cache.mjs`, keyed on the entry's immutable coordinates), and shipped between CI jobs with the rest of `target/`, so a version is compiled once and then restored.

The script also regenerates the tracked wrapper modules (one two-line JSON import per entry) and `vendored/index.ts`, the table keyed by lowercase class id with the family, interface id and a dynamic import; CI's drift assertion fails when they are stale. Vite emits each artifact as its own chunk; the entry bundle carries none.

The table is reachable only through the `@obsidion/contracts/vendored` subpath. The package index never imports it, and Metro's block list refuses the directory, so a bundler that cannot code-split never inlines it by accident. A composition root opts in: the web wallet calls `registerVendoredArtifacts(VENDORED_ARTIFACTS)` at boot; mobile does not register anything yet, so every retired class resolves as unvendored there.

`test/artifacts/vendoredClassIds.test.ts` recomputes every vendored artifact's class id and fails when it differs from its key, and checks the table against `versions.json`. With `VERIFY_ONCHAIN_CLASS_ID=1`, `OXIDE_MANIFEST_URL` and `OXIDE_PORTAL` set, it also walks every retired deployment of that manifest and requires its token and broadcaster classes to be vendored or current.

## Resolution and adapters

`resolveContractVersion(family, declared)` in `@obsidion/sdk` turns a declaration into `supported` (with the artifact loader) or `unsupported` with a reason: `no-declaration`, `unknown-interface`, `no-artifact`, or `class-mismatch` when the chain runs another class than declared. It makes no PXE or RPC call.

`registerVendoredInstance` binds a supported version PXE-first: it fetches the instance, refuses a class mismatch, and registers class and instance so a service bound to that address takes the retired artifact from the PXE. The identity of the artifact, not the wrapper, decides how calls are encoded.

Adapters live in `packages/sdk/src/services/adapters/`, one table per family keyed by interface id, exposing only what the retired lanes call. Callers select by the interface id a resolution carries and never touch a contract method by name across generations.

- **Paylink escrows** (`paylinkEscrow.ts`) resolve through `escrowVersionForLink`, whose versions list is the current compile followed by the vendored escrow classes. The adapter builds `claim`, `refund` and, for direct links, `claim_to_l1`, and normalizes the note `sync_note` returns to today's shape. Three generations exist: `v3` (current), `v2` (profile 0.5–0.8: claim and refund take a transfer-meta array), and `v1` (profile 0.1–0.4: no `claim_to_l1`, and two refund functions named by where the claim window stands, so the caller reads the note and chain time first; the direct flavor refunds only `msg_sender`, so it cannot be sponsored through the FPC). An operation a generation lacks throws `PaylinkOperationUnavailableError`.
- **ClaimFPC** (`claimFpc.ts`) supplies the entrypoint and subscription-read arguments. The first generation (profile 0.1–0.5) had one rail, so `sponsor`, `has_subscription` and `get_subscription_uses` take no `rail_id`; it onboarded through a name-claim-specific entrypoint this build does not drive, so an account can ride `sponsor` on a subscription it already holds there but cannot open a new one. The onboarding code resolves the deployed FPC's generation from its on-chain class (`resolveDeployedVersion`) once per address.
- **OxideToken / SIPABroadcaster** each have one generation so far.

`adapters/adapters.test.ts` builds every adapter's calls against the real artifact of each generation (this build's compile for the current id, the vendored one otherwise) and encodes them through the ABI, so a moved signature fails there before it fails on chain.

An unsupported retired deployment never opens the migration modal and is never retried. When the modal is open for a residual elsewhere it is listed as one line asking for an app update.

## Build-time check

`vite build` in the web wallet, when it bakes a profile, fetches every manifest the profile's versions name and fails when a referenced class id is neither this build's compile nor vendored, or when a declared interface id has no adapter. The failure names the contract, the class and where it was referenced. A manifest entry that declares nothing passes the build and is unsupported at runtime.

## Vendoring a new version

When an oxide roll or a wallet release retires a class that users may still hold value on:

1. Find the commit whose sources produced the deployed class, and the toolchain release its deploy used. Oxide contracts compile with `--inliner-aggressiveness 0` on the release `noir-projects/bootstrap.sh` pins; the class id only matches the chain when both match. A release that needs a toolchain other than the current one is installed with `VERSION=<v> aztec-up`, on developer machines and in CI's setup step.
2. From `packages/contracts`, run `node scripts/vendor-artifact.mjs --sha <commit> --package <path inside the submodule> --artifact <compiled file name> --family <family> --interface <id>`. It compiles the package at that commit exactly as the build does, records the class id it produced in `versions.json`, and regenerates the wrappers and the index table.
3. If the interface id is new, add it to `SUPPORTED_INTERFACE_IDS` in `@obsidion/core/constants` and an adapter entry in the family's table. The sdk test asserts every supported id has an adapter.
4. Run the parity test, and the on-chain variant against the manifest that references the class.

Our own contracts vendor the same way from this repository's history with `--submodule .`; the build checks the commit out as a worktree together with the oxide submodule it pinned.

Remove an entry only when no manifest entry and no profile version references its class id any more.

## Why the artifacts are compiled at build time

Compiling from pinned sources keeps the repository free of multi-megabyte artifacts and keeps retired versions on the same footing as the live ones: the same toolchain install, the same cache, the same drift assertion. The version list is the contract; the class id in each entry is what every build proves it can reproduce.

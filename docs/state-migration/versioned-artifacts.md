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
- **Paylinks.** A link carries its escrow interface id in the inline codec (key 11). The persisted row keeps the link, so a refund re-parses it. A link without the field is one an earlier build minted: the claimer tries every known escrow version newest first and takes the first whose derived escrow is initialized on chain, falling back to the current compile for a deposit that has not mined yet.

## The artifact store

`packages/contracts/src/artifacts/vendored/` holds one compiled JSON per retired class id with a wrapper module that imports it, and an index table keyed by lowercase class id with the family, interface id and a dynamic import. Vite emits each artifact as its own chunk; the entry bundle carries none.

The table is reachable only through the `@obsidion/contracts/vendored` subpath. The package index never imports it, and Metro's block list refuses the directory, so a bundler that cannot code-split never inlines it by accident. A composition root opts in: the web wallet calls `registerVendoredArtifacts(VENDORED_ARTIFACTS)` at boot; mobile does not register anything yet, so every retired class resolves as unvendored there.

`test/artifacts/vendoredClassIds.test.ts` recomputes every vendored artifact's class id and fails when it differs from its key. With `VERIFY_ONCHAIN_CLASS_ID=1`, `OXIDE_MANIFEST_URL` and `OXIDE_PORTAL` set, it also walks every retired deployment of that manifest and requires its token and broadcaster classes to be vendored or current.

## Resolution and adapters

`resolveContractVersion(family, declared)` in `@obsidion/sdk` turns a declaration into `supported` (with the artifact loader) or `unsupported` with a reason: `no-declaration`, `unknown-interface`, `no-artifact`, or `class-mismatch` when the chain runs another class than declared. It makes no PXE or RPC call.

`registerVendoredInstance` binds a supported version PXE-first: it fetches the instance, refuses a class mismatch, and registers class and instance so a service bound to that address takes the retired artifact from the PXE. The identity of the artifact, not the wrapper, decides how calls are encoded.

Adapters live in `packages/sdk/src/services/adapters/`, one table per family keyed by interface id, exposing only what the retired lanes call. A `v1` entry wraps today's wrapper; a later interface adds an entry with its own encoding, and callers keep selecting by the interface id a resolution carries. Paylink escrows resolve through `escrowVersionForLink`, whose versions list is the current compile followed by the vendored escrow classes.

An unsupported retired deployment never opens the migration modal and is never retried. When the modal is open for a residual elsewhere it is listed as one line asking for an app update.

## Build-time check

`vite build` in the web wallet, when it bakes a profile, fetches every manifest the profile's versions name and fails when a referenced class id is neither this build's compile nor vendored, or when a declared interface id has no adapter. The failure names the contract, the class and where it was referenced. A manifest entry that declares nothing passes the build and is unsupported at runtime.

## Vendoring a new version

When an oxide roll or a wallet release retires a class that users may still hold value on:

1. Check out the sources at the retired commit and compile the contract with the flags its deploy used. Oxide contracts compile with `aztec compile --silence-warnings --inliner-aggressiveness 0` on the toolchain oxide's `noir-projects/bootstrap.sh` pins; the class id only matches the chain when the toolchain matches.
2. From `packages/contracts`, run `node scripts/vendor-artifact.mjs <compiled.json> --family <family> --interface <id>`. It copies the JSON under its computed class id, writes the wrapper, and prints the table entry.
3. Add the entry to `src/artifacts/vendored/index.ts`, newest first within its family.
4. If the retired interface differs from any in `SUPPORTED_INTERFACE_IDS`, add the id there and an adapter entry in the family's table. The sdk test asserts every supported id has an adapter.
5. Run the parity test, and the on-chain variant against the manifest that references the class.

Remove a vendored artifact only when no manifest entry and no profile version references its class id any more.

## Why the artifacts are committed

Retired artifacts are committed rather than fetched at runtime so a retired lane works offline and needs no artifact hosting from oxide. Storing once per class id rather than once per deployment keeps the repo growth to distinct compiles: staging v3 and v6 share one token and one broadcaster class.

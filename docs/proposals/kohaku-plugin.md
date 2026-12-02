---
title: zk.money as a Kohaku plugin
description: Spike findings for zk.money as a privacy plugin in the Ethereum Foundation's Kohaku SDK (shield, balance, unshield), the upstream changes it needs, and a draft issue for the Kohaku maintainers
status: Draft
---

# zk.money as a Kohaku plugin

The spike package is [`packages/kohaku-plugin`](../../packages/kohaku-plugin/README.md). It implements Kohaku's `PluginInstance` for shield, balance and unshield, with the account's passkey prompted in the host's window. Private transfers and account onboarding are out of scope.

**Verdict.** zk.money fits Kohaku's plugin interface. Balance runs on mainnet through only what the host hands the plugin, and shield runs as far as a live run without a registered name can take it. Unshield is wired but has one hard blocker: the Oxide TEE co-signer client calls the global `fetch` and takes no injected one. Two costs need decisions before this ships: the PXE writes about 16 MB of contract artifacts into the host's storage, and the prover downloads about 20 MB of CRS plus up to 30 MB (gzip) of circuits and artifacts on demand.

| Question | Answer | Evidence |
| --- | --- | --- |
| 1. Storage | **Go**, with one upstream change to keep artifacts out of the store | Live mainnet run, `test/kvStore.test.ts` |
| 2. Network | **Go for balance and shield; no-go for unshield** until `@oxide/oxide-client` takes a `fetch` | Live run with a global-fetch trap, static audit |
| 3. Keys | **Go with passkeys.** A non-passkey P-256 key is also accepted | Contract source, SDK sandbox test, `test/passkey.test.ts` |
| 4. Size | 0.67 MB gzip with the plugin; up to 36 MB gzip on demand; 20 MB CRS on the first proof | `pnpm measure:bundle` |

## What the spike runs

The live suite (`pnpm test:live`) boots the plugin on the `prod-v6` config profile (`https://cdn.zk.money/profiles/v6/current.json`) through a Kohaku `Host`: `MeteredStorage` for `storage`, Kohaku's viem adapter for `provider`, and a `network.fetch` that records every request. The test replaces `globalThis.fetch` with a trap that records any request that does not go through the host. It uses a fresh software passkey, so the account is empty. Four runs on 2 December 2026, each with a new account:

| Step | Time |
| --- | --- |
| Boot: profile, Oxide manifest, deployment table, PXE, account, three tokens (one passkey prompt) | 3.6 to 6.5 s |
| First `balance`: PXE sync, SIPA scan and claim, three `balance_of` reads | 3.1 to 3.2 s |
| Second `balance` | 0.15 to 0.20 s |
| Reopen from the same Kohaku storage (one passkey prompt) | 0.7 to 0.9 s |
| First `balance` after the reopen | 1.3 to 2.6 s |

The reopened plugin opens the same account and reads the same balances. Host requests per run: 6 to `cdn.zk.money` and 56 to 66 to the Aztec node. L1 reads go through `host.provider`. The trap caught nothing.

Not run live: a shield to a registered name (it needs a name we may resolve against), a sweep that the claim picks up, and an unshield (both need a funded account with a ClaimFPC subscription). The unit tests cover the CCIP request, the witness the passkey signs, and the proven-tx capture.

## 1. Storage

Kohaku's `Storage` is async string `get` and `set`, with no delete, range scan or transaction. The PXE needs an `AztecAsyncKVStore`: ordered range scans, multimaps and transactions. `KohakuKvStore` bridges the two. It keeps the store in memory, ordered by the same encodings as kv-store's own backends (`ordered-binary` keys, `msgpackr` values). It persists as a journal of committed transactions plus a snapshot in 512 KiB chunks, and writes a new snapshot once the journal outgrows the last one. A commit writes its journal entry before the head, so a crash between the two loses only that commit.

Measured after the first session, over the same four runs:

| | |
| --- | --- |
| Held in storage | 16.0 M characters |
| Of that, `map:contract_artifacts` | 15.98 M characters (99.8%) |
| Everything else (account keys, notes, capsules, sync state, the wallet's SIPA records) | about 30 K characters |
| Storage writes | 137 to 177 calls, 30.9 to 39.7 M characters written |
| Held after the reopened session | 19.6 to 22.1 M characters |

**Deposit hints survive.** `store_deposit` writes a swept deposit's hint into the PXE's capsule store. That store is a container of the same `AztecAsyncKVStore` (`map:capsules` in the run above), so it persists through the same journal and snapshot. The unit test reopens the store through both the journal and a compacted snapshot and reads the values back. A real swept deposit was not claimed in the live run.

What to fix:

- **The PXE stores every contract artifact in its own store**, and stores them again on each boot (the 3.6 to 6.1 M characters the reopened session added). Per-account state is about 30 K characters. With artifacts kept out of the store, Kohaku storage holds only that.
- **Host write cost.** kohaku-cli's `Storage` re-encrypts and rewrites its whole JSON file on each `set`. With a 16 MB store, 150 writes cost gigabytes of disk writes per session. The plugin batches writes into one journal entry per transaction, but the host should be able to batch too.
- **No delete.** Old snapshot chunks and journal entries are overwritten with `""`, so their keys stay.

## 2. Network

Routed through `host.network.fetch` and covered by the live trap: the config profile, the Oxide manifest, contract artifacts (`ContractService.fetchFunction`) and the Aztec node's JSON-RPC. foundation's `defaultFetch` calls the global `fetch` with no way to swap it, so the plugin passes its own `JsonRpcFetch` to `createAztecNodeClient`, a public option. L1 reads go through `host.provider` with viem's `custom` transport. The SIPA resolver's CCIP gateway goes through viem's `ccipRead.request` over the host's fetch. That path is unit-tested; the live probe used a name nobody holds, so the resolver refused it on L1 before the gateway.

Not routable today. These are from a static audit; the live run did not prove anything:

| Path | Transport | Fix |
| --- | --- | --- |
| Oxide TEE co-signer: `loadTeeSigner` → `FleetSigner.connect` → `enclave_transport.ts` `postFrame`, and `pinned_enclave.ts` | global `fetch`, no option | **Blocker.** `@oxide/oxide-client`: a `fetch` option on `FleetSignerOptions`, passed to `verifyAndPin`, `postFrame` and `PinnedEnclave` |
| bb.js WASM | global `fetch` of a `data:` URL, or of `wasmPath` | bb.js: take the WASM as bytes or a `WebAssembly.Module` |
| bb.js CRS (`crs.aztec-cdn.foundation`), cached in IndexedDB through `idb-keyval` | global `fetch`; storage outside the host | bb.js: take CRS bytes or a `fetch`. Workaround: `skipSrsInit`, then load the points with `srsInitSrs` and `srsInitGrumpkinSrs` |
| ACVM and noirc_abi WASM | global `fetch` of an asset URL | Workaround: initialize both with bytes first |

## 3. Keys

The production `ObsidionAccountAlpha` verifies only WebAuthn P-256 ([`webauthn.nr`](../../packages/contracts/contracts/alpha/alpha_account/src/webauthn.nr)). It checks that the key is in the passkey set the address commits to, that `clientDataJSON` carries the challenge at byte 36, and the P-256 signature over `sha256(authenticatorData ‖ sha256(clientDataJSON))`. It does not check the RP ID hash, the flags or the origin. The secp256k1 contract (`alpha_account_test`) is a test contract with another class id, so another address.

- **Passkeys (built).** One WebAuthn `get` with the PRF extension gives the master secret, so an existing zk.money account opens with no onboarding. Each unshield prompts once more, for the batch's signature. Kohaku's `Host` has no signer or prompt, so the ceremony comes in through `params.prompt`, and `windowPasskeyPrompt(rpId)` runs it in the window. The live run took one prompt per session and none for reads. The plugin also needs the credential id, the public key, the PRF slot and the account's passkey set, which only the wallet's identity map holds today.
- **A key from `deriveAt` (not built).** A P-256 scalar from `deriveAt` under a new purpose can sign the same witness with synthetic `authenticatorData` and `clientDataJSON`. The SDK's sandbox test [`productionKeyBinding.sandbox.test.ts`](../../packages/sdk/test/alpha_account/productionKeyBinding.sandbox.test.ts) proves against the production artifact with exactly such a key ([`softwareWebauthn.ts`](../../packages/sdk/test/utils/wallet/softwareWebauthn.ts)). The master secret could come from `deriveAt` too. That gives a mnemonic-portable account, which is Kohaku's model, but a new account that needs onboarding, and the key loses the passkey's user verification.

## 4. Size

A Vite 8 build of the plugin's public entry (`pnpm measure:bundle`):

| Kind | Files | Raw | gzip | When it loads |
| --- | --- | --- | --- | --- |
| Plugin entry | 1 | 2.9 MB | 0.67 MB | With the plugin |
| bb.js prover, WASM inlined as base64 | 4 | 10.4 MB | 7.7 MB | First proof; one of its two builds, about half |
| Kernel circuits, proving | 32 | 24.5 MB | 14.1 MB | First proof; a tx loads a few |
| Kernel circuits, simulation | 22 | 3.2 MB | 1.5 MB | First simulation |
| Contract artifacts the flows run | 12 | 17.5 MB | 6.5 MB | When a flow first calls the contract |
| Contract artifacts no plugin flow runs | 8 | 11.9 MB | 3.8 MB | Never |
| WASM: ACVM, noirc_abi, sqlite | 3 | 5.4 MB | 1.6 MB | ACVM and noirc_abi at the first simulation; sqlite never, as the store is injected |

The CRS is not in the bundle. On the first proof, bb.js downloads 2^19 compressed G1 points (16 MiB; 8 MiB on iOS) and 2^16 Grumpkin points (4 MiB). The host's bundler also needs the `buffer`, `assert`, `util` and `path` polyfills and two shims (`@crate-crypto/node-eth-kzg`, `node:module`), as the web wallet has.

## Other things the spike found

- **Assets.** The pinned `dep-v6` deployment table takes DAI, sUSDS and steakUSDC deposits, and swaps USDC and USDT into DAI. USDS is not in it, so the plugin refuses USDS with `UnsupportedAssetError`. Balances are per row token. Unshield is DAI only.
- **`@kohaku-eth/plugins`** ships ESM with extensionless relative imports (`export * from './base'`), which Node cannot load. Bundlers can.
- **The PXE's lazy entry** imports artifacts as JSON with no import attributes, so only a bundler loads it. The live suite runs it under Vite.

## Upstream changes

Oxide:

1. `@oxide/oxide-client`: a `fetch` option on `FleetSignerOptions`, passed to every enclave request. This blocks unshield.
2. Import `SpongeBlob` and `Poseidon2Sponge` from a pure `@aztec-labs/blob-lib` subpath, so a browser bundle needs no KZG shim.

Aztec:

3. PXE: keep contract artifacts out of the per-wallet store, or take an artifact source the host keeps elsewhere, and do not store an artifact again when it is already stored.
4. bb.js: take the CRS as bytes or through a `fetch`, and keep its cache in host storage; take the WASM as bytes or a module.
5. `@aztec-labs/foundation`: a `fetch` in `JsonRpcFetchConfig`, so the plugin's `JsonRpcFetch` goes away.
6. `@aztec-labs/kv-store`: export the interface conformance suites, so a third-party store tests against the same cases as Aztec's.

zk.money (our packages):

7. `ObsidionWallet.sendTx`: an option to prove and return the `Tx` without submitting it. The plugin gets this today by building the wallet over a node proxy whose `sendTx` holds the tx and throws.
8. front-core: export `kvBackend`, and let `setupSipaDiscovery` run without `scans` when `historical` is set.
9. `@obsidion/contracts`: let a front name the artifacts it may load, which drops the 11.9 MB of artifacts no plugin flow runs.
10. `createNode` takes a `JsonRpcFetch`; `loadTeeSigner` takes a viem public client without a cast.

Kohaku:

11. `Storage`: delete and a batched write, or a blob API, so a host does not rewrite its whole file for each journal entry.
12. `Host`: an optional signer or WebAuthn prompt capability, as Privacy Pools' `EnvelopeSigner` is for its notes.
13. Publish ESM that Node can load.

## Draft issue for the Kohaku maintainers

> **Would you accept an L2 privacy plugin that proves on the device?**
>
> We build zk.money, a private wallet for stablecoins on Aztec through Oxide's bridge. We have a working spike of zk.money as a Kohaku plugin: `balance` runs on mainnet through only what the host provides, `prepareShield` resolves deposit addresses the same way, and `prepareUnshield` is wired. Before we go further, we want to know whether a plugin of this shape fits Kohaku.
>
> How it maps to the plugin interface:
>
> - `prepareShield` returns an ERC-20 transfer to a fresh stealth deposit address that a resolver issues for the recipient. A relayer sweeps it into the recipient's private L2 balance. Nothing else happens on L1.
> - `prepareUnshield` returns a private operation that is a proven Aztec transaction. The broadcaster sends it to an Aztec node, and a relayer releases the withdrawal on L1. The user pays no L1 gas.
> - `balance` reads a private execution environment (PXE) that syncs notes from an Aztec node.
>
> How it differs from Privacy Pools and Tornado Cash:
>
> 1. **Proving on the device.** The client proves each private operation in WASM. The page loads 0.7 MB gzip with the plugin. The first proof loads about 4 MB gzip of prover, up to 14 MB gzip of kernel circuits (a transaction uses a few of them), up to 6.5 MB gzip of contract artifacts, and downloads a 20 MB proving key (CRS). Would you bundle a plugin of this size with the SDK, or should it be a separate package that a wallet installs?
> 2. **State size.** The private state is small (about 30 KB for a new account), but the PXE keeps about 16 MB of contract artifacts in its store today. We are working to move those out. Is there a size limit you expect a plugin to keep in `host.storage`? Would you add a delete and a batched write to `Storage`?
> 3. **Passkey signing.** Accounts are signed by a passkey (WebAuthn P-256), and the account key derives from the passkey's PRF output, so existing users open their account with no new seed. The host has no way to prompt today, so the plugin takes the prompt as a parameter. Would you take an optional signer or WebAuthn capability on `Host`? We could also derive a P-256 key with `deriveAt`, which makes the account portable with the mnemonic but loses the passkey's user verification.
> 4. **Workers and WASM.** The prover and the circuit simulator load WASM and can use workers. Is there a policy for plugins that need them, given that a wallet may run plugin code in an isolated worker or iframe?
> 5. **A third-party attestation service.** Each private operation is co-signed by Oxide's TEE service over HTTP. It will go through `host.network.fetch` once the client takes one.
>
> We can share the spike and its measurements, and we would maintain the plugin.

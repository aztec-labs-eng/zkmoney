---
title: zk.money as a Kohaku plugin
description:
  Spike findings for zk.money as a privacy plugin in the Ethereum Foundation's Kohaku SDK (shield,
  balance, unshield), the upstream changes it needs, and a draft issue for the Kohaku maintainers
status: Draft
---

# zk.money as a Kohaku plugin

The spike package is [`packages/kohaku-plugin`](../../packages/kohaku-plugin/README.md). It
implements Kohaku's `PluginInstance` for shield, balance and unshield. The wallet passes in the
account (a passkey, a key from the Kohaku keystore, or its own signer) and who pays for its L2 txs
(zk.money's ClaimFPC, or any Aztec fee payment method), so a zk.money name is optional. Private
transfers and name registration are out of scope.

**Verdict.** zk.money fits Kohaku's plugin interface. On testnet, an account with no zk.money name,
keys from the Kohaku keystore and fees paid by Aztec's SponsoredFPC ran the whole flow through the
plugin: shield to its own deposit address, the relayer's sweep, balance, and unshield to L1. Balance
also runs on mainnet through only what the host hands the plugin. One network gap is left: the Oxide
TEE co-signer client calls the global `fetch` and takes no injected one, so unshield reaches the TEE
fleet outside the host. Two costs need decisions before this ships: the PXE writes about 16 MB of
contract artifacts into the host's storage, and the prover downloads about 20 MB of CRS plus up to
30 MB (gzip) of circuits and artifacts on demand.

| Question   | Answer                                                                                        | Evidence                                                                          |
| ---------- | --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| 1. Storage | **Go**, with one upstream change to keep artifacts out of the store                           | Live mainnet run, `test/kvStore.test.ts`                                          |
| 2. Network | **Go for balance and shield; no-go for unshield** until `@oxide/oxide-client` takes a `fetch` | Live runs with a global-fetch trap, static audit                                  |
| 3. Keys    | **Go with passkeys or keystore keys**; both are built                                         | Contract source, live testnet run, `test/passkey.test.ts`, `test/account.test.ts` |
| 4. Size    | 0.67 MB gzip with the plugin; up to 36 MB gzip on demand; 20 MB CRS on the first proof        | `pnpm measure:bundle`                                                             |

## What the spike runs

The live suite (`pnpm test:live`) boots the plugin on the `prod-v6` config profile
(`https://cdn.zk.money/profiles/v6/current.json`) through a Kohaku `Host`: `MeteredStorage` for
`storage`, Kohaku's viem adapter for `provider`, and a `network.fetch` that records every request.
The test replaces `globalThis.fetch` with a trap that records any request that does not go through
the host. It uses a fresh software passkey, so the account is empty. Four runs on 2 December 2026,
each with a new account:

| Step                                                                                             | Time           |
| ------------------------------------------------------------------------------------------------ | -------------- |
| Boot: profile, Oxide manifest, deployment table, PXE, account, three tokens (one passkey prompt) | 3.6 to 6.5 s   |
| First `balance`: PXE sync, SIPA scan and claim, three `balance_of` reads                         | 3.1 to 3.2 s   |
| Second `balance`                                                                                 | 0.15 to 0.20 s |
| Reopen from the same Kohaku storage (one passkey prompt)                                         | 0.7 to 0.9 s   |
| First `balance` after the reopen                                                                 | 1.3 to 2.6 s   |

The reopened plugin opens the same account and reads the same balances. Host requests per run: 6 to
`cdn.zk.money` and 56 to 66 to the Aztec node. L1 reads go through `host.provider`. The trap caught
nothing.

### Testnet: an account without a name

`live/testnet.live.test.ts` runs the plugin on the `staging-v6` profile
(`https://cdn.staging.zk.money/profiles/v6/current.json`), whose pinned bridge is the test token TST
on Sepolia. The account is `keystoreAccount` over a Kohaku `MnemonicKeystore`, and
`sponsoredFpcSponsorship()` pays its L2 txs. The test plays the wallet: it signs the L1 transfer
with a funded Sepolia key and sends the unshield through `createZkMoneyBroadcaster`. Runs on 2
December 2026:

| Step                                                                                          | Time           |
| --------------------------------------------------------------------------------------------- | -------------- |
| Boot, with no prompt                                                                          | 2.4 to 3.9 s   |
| First `balance`                                                                               | 1.1 to 2.4 s   |
| `prepareShield` of 5 TST: derive the deposit address, then prove and mine its L2 announcement | 20.8 s         |
| The L1 transfer, signed by the test, until mined                                              | 12.4 s         |
| From the mined transfer until `balance` shows 5 TST: the relayer's sweep, the claim           | 32 s           |
| `prepareUnshield` of 1 TST: the TEE co-signs, the account signs, the PXE proves               | 11.4 to 14.2 s |
| `broadcast` to the Aztec node                                                                 | 0.3 s          |
| From the broadcast until the L1 release                                                       | about 37 min   |

The unshield ran in L2 block 92179, and the stablecoin withdrawal executor paid 0.8 TST to the
Sepolia address at 13:42:12 UTC; the rest of the 1 TST went to the withdrawal's fees. The release
waits for the epoch proof, which is most of the 37 minutes. The global-fetch trap caught 2 requests,
both to the TEE fleet during `prepareUnshield`. Boot, balance and the sweep caught none.

Not run live: anything on the ClaimFPC path (a shield to a registered name, a ClaimFPC-paid
announcement or unshield), because the spike registers no name. The unit tests cover the CCIP
request, the witness the passkey and the keystore key sign, and the proven-tx capture.

## 1. Storage

Kohaku's `Storage` is async string `get` and `set`, with no delete, range scan or transaction. The
PXE needs an `AztecAsyncKVStore`: ordered range scans, multimaps and transactions. `KohakuKvStore`
bridges the two. It keeps the store in memory, ordered by the same encodings as kv-store's own
backends (`ordered-binary` keys, `msgpackr` values). It persists as a journal of committed
transactions plus a snapshot in 512 KiB chunks, and writes a new snapshot once the journal outgrows
the last one. A commit writes its journal entry before the head, so a crash between the two loses
only that commit.

Measured after the first session, over the same four runs:

|                                                                                        |                                                     |
| -------------------------------------------------------------------------------------- | --------------------------------------------------- |
| Held in storage                                                                        | 16.0 M characters                                   |
| Of that, `map:contract_artifacts`                                                      | 15.98 M characters (99.8%)                          |
| Everything else (account keys, notes, capsules, sync state, the wallet's SIPA records) | about 30 K characters                               |
| Storage writes                                                                         | 137 to 177 calls, 30.9 to 39.7 M characters written |
| Held after the reopened session                                                        | 19.6 to 22.1 M characters                           |

**Deposit hints survive.** `store_deposit` writes a swept deposit's hint into the PXE's capsule
store. That store is a container of the same `AztecAsyncKVStore` (`map:capsules` in the run above),
so it persists through the same journal and snapshot. The unit test reopens the store through both
the journal and a compacted snapshot and reads the values back. A real swept deposit was not claimed
in the live run.

What to fix:

- **The PXE stores every contract artifact in its own store**, and stores them again on each boot
  (the 3.6 to 6.1 M characters the reopened session added). Per-account state is about 30 K
  characters. With artifacts kept out of the store, Kohaku storage holds only that.
- **Host write cost.** kohaku-cli's `Storage` re-encrypts and rewrites its whole JSON file on each
  `set`. With a 16 MB store, 150 writes cost gigabytes of disk writes per session. The plugin
  batches writes into one journal entry per transaction, but the host should be able to batch too.
- **No delete.** Old snapshot chunks and journal entries are overwritten with `""`, so their keys
  stay.

## 2. Network

Routed through `host.network.fetch` and covered by the live trap: the config profile, the Oxide
manifest, contract artifacts (`ContractService.fetchFunction`) and the Aztec node's JSON-RPC.
foundation's `defaultFetch` calls the global `fetch` with no way to swap it, so the plugin passes
its own `JsonRpcFetch` to `createAztecNodeClient`, a public option. L1 reads go through
`host.provider` with viem's `custom` transport. The SIPA resolver's CCIP gateway goes through viem's
`ccipRead.request` over the host's fetch. That path is unit-tested; the live probe used a name
nobody holds, so the resolver refused it on L1 before the gateway.

Not routable today. These are from a static audit; the live run did not prove anything:

| Path                                                                                                                       | Transport                                         | Fix                                                                                                                                     |
| -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Oxide TEE co-signer: `loadTeeSigner` → `FleetSigner.connect` → `enclave_transport.ts` `postFrame`, and `pinned_enclave.ts` | global `fetch`, no option                         | **Blocker.** `@oxide/oxide-client`: a `fetch` option on `FleetSignerOptions`, passed to `verifyAndPin`, `postFrame` and `PinnedEnclave` |
| bb.js WASM                                                                                                                 | global `fetch` of a `data:` URL, or of `wasmPath` | bb.js: take the WASM as bytes or a `WebAssembly.Module`                                                                                 |
| bb.js CRS (`crs.aztec-cdn.foundation`), cached in IndexedDB through `idb-keyval`                                           | global `fetch`; storage outside the host          | bb.js: take CRS bytes or a `fetch`. Workaround: `skipSrsInit`, then load the points with `srsInitSrs` and `srsInitGrumpkinSrs`          |
| ACVM and noirc_abi WASM                                                                                                    | global `fetch` of an asset URL                    | Workaround: initialize both with bytes first                                                                                            |

## 3. Keys

The production `ObsidionAccountAlpha` verifies only WebAuthn P-256
([`webauthn.nr`](../../packages/contracts/contracts/alpha/alpha_account/src/webauthn.nr)). It checks
that the key is in the passkey set the address commits to, that `clientDataJSON` carries the
challenge at byte 36, and the P-256 signature over
`sha256(authenticatorData ‖ sha256(clientDataJSON))`. It does not check the RP ID hash, the flags or
the origin. The secp256k1 contract (`alpha_account_test`) is a test contract with another class id,
so another address.

- **Passkeys (built).** One WebAuthn `get` with the PRF extension gives the master secret, so an
  existing zk.money account opens with no onboarding. Each unshield prompts once more, for the
  batch's signature. Kohaku's `Host` has no signer or prompt, so the ceremony comes in through
  `params.prompt`, and `windowPasskeyPrompt(rpId)` runs it in the window. The live run took one
  prompt per session and none for reads. The plugin also needs the credential id, the public key,
  the PRF slot and the account's passkey set, which only the wallet's identity map holds today.
- **A key from `deriveAt` (built).** `keystoreAccount(host.keystore, { index })` derives the P-256
  signing key at `m/31339'/1'/{index}'/0'` and the master secret at `/1'`, and signs the witness
  with synthetic `authenticatorData` and `clientDataJSON`. The SDK's sandbox test
  [`productionKeyBinding.sandbox.test.ts`](../../packages/sdk/test/alpha_account/productionKeyBinding.sandbox.test.ts)
  proves against the production artifact with such a key, and the testnet run signed its shield
  announcement and its unshield with one. The account is portable with the mnemonic, which is
  Kohaku's model, and needs no prompt, but the key has no user verification of its own. It is a new
  account, with no zk.money name.

## 4. Size

A Vite 8 build of the plugin's public entry (`pnpm measure:bundle`):

| Kind                                   | Files | Raw     | gzip    | When it loads                                                                      |
| -------------------------------------- | ----- | ------- | ------- | ---------------------------------------------------------------------------------- |
| Plugin entry                           | 1     | 2.9 MB  | 0.67 MB | With the plugin                                                                    |
| bb.js prover, WASM inlined as base64   | 4     | 10.4 MB | 7.7 MB  | First proof; one of its two builds, about half                                     |
| Kernel circuits, proving               | 32    | 24.5 MB | 14.1 MB | First proof; a tx loads a few                                                      |
| Kernel circuits, simulation            | 22    | 3.2 MB  | 1.5 MB  | First simulation                                                                   |
| Contract artifacts the flows run       | 12    | 17.5 MB | 6.5 MB  | When a flow first calls the contract                                               |
| Contract artifacts no plugin flow runs | 8     | 11.9 MB | 3.8 MB  | Never                                                                              |
| WASM: ACVM, noirc_abi, sqlite          | 3     | 5.4 MB  | 1.6 MB  | ACVM and noirc_abi at the first simulation; sqlite never, as the store is injected |

The CRS is not in the bundle. On the first proof, bb.js downloads 2^19 compressed G1 points (16 MiB;
8 MiB on iOS) and 2^16 Grumpkin points (4 MiB). The host's bundler also needs the `buffer`,
`assert`, `util` and `path` polyfills and two shims (`@crate-crypto/node-eth-kzg`, `node:module`),
as the web wallet has.

## Accounts without a name

A zk.money account is an Aztec account contract whose address commits to its master secret and its
P-256 keys. A name is a separate registration on L1. So the plugin takes three things from the
wallet:

- **The account** (`params.account`): a source that returns the master secret and a signer.
  `passkeyAccount` and `keystoreAccount` are the two built-in sources (see [Keys](#3-keys)).
- **Who pays** (`params.sponsorship`). zk.money's ClaimFPC admits an account on its registered rail
  only after the account's name registration minted the rail's subscription. An account without a
  name brings an Aztec fee payment method instead. `sponsoredFpcSponsorship()` uses the SponsoredFPC
  that Aztec deploys on testnet. Mainnet has no free sponsor, so there a wallet brings a paymaster
  or fee juice.
- **The TEE fleet** (`params.enclaveUrl`), which overrides the manifest's enclave URL. The client
  pins only an enclave that the portal's TeeRegistry holds, so another host can proxy or mirror the
  fleet but cannot bring another key.

**Shield to the account's own address** derives a SIPA from the master secret, as the web wallet
does for its own deposit addresses. No resolver takes part. Oxide's relayer sweeps an address only
after an L2 broadcast announces it, so `prepareShield` sends that broadcast, paid by the
sponsorship, and returns the L1 transfer when the broadcast is mined. Each self-shield costs one
sponsored L2 tx. A zk.money name still resolves through the deployment's resolver. Another account's
Aztec address is refused, because only its holder can derive its deposit addresses.

**Two paths for the announcement.** ClaimFPC's entrypoint batches the announcement's calls with no
signature. Aztec's signerless send (`NO_FROM`) takes one call only, so with any other fee payment
method the account sends the announcement from its own entrypoint and signs it. A keystore account
signs with no prompt. A passkey account would prompt once.

**Unshield** is the same TEE-attested burn on both paths: `exitToL1PrivateSponsored` with ClaimFPC,
`exitToL1Private` with a fee payment method. The claim of a swept deposit is a simulation, not a tx,
so it needs no sponsor.

## Other things the spike found

- **Assets.** The pinned `dep-v6` deployment table takes DAI, sUSDS and steakUSDC deposits, and
  swaps USDC and USDT into DAI. USDS is not in it, so the plugin refuses USDS with
  `UnsupportedAssetError`. Balances are per row token. Unshield takes only the pinned bridge's
  token: DAI on mainnet, TST on staging.
- **`@kohaku-eth/plugins`** ships ESM with extensionless relative imports
  (`export * from './base'`), which Node cannot load. Bundlers can.
- **The PXE's lazy entry** imports artifacts as JSON with no import attributes, so only a bundler
  loads it. The live suite runs it under Vite.
- **The host's L1 provider must serve log history.** The deposit scan reads the deployment's logs
  from its deployment block. The public Sepolia RPC (`ethereum-sepolia-rpc.publicnode.com`) refuses
  with `pruned history unavailable`, so the testnet run used Alchemy.
- **Staging rolled away from its pin.** The staging deployment runs Oxide `c32454f0` while the
  profile pins `7b812654`. The client warns and goes on, and the testnet run passed.

## Upstream changes

Oxide:

1. `@oxide/oxide-client`: a `fetch` option on `FleetSignerOptions`, passed to every enclave request.
   This blocks unshield.
2. Import `SpongeBlob` and `Poseidon2Sponge` from a pure `@aztec-labs/blob-lib` subpath, so a
   browser bundle needs no KZG shim.

Aztec:

3. PXE: keep contract artifacts out of the per-wallet store, or take an artifact source the host
   keeps elsewhere, and do not store an artifact again when it is already stored.
4. bb.js: take the CRS as bytes or through a `fetch`, and keep its cache in host storage; take the
   WASM as bytes or a module.
5. `@aztec-labs/foundation`: a `fetch` in `JsonRpcFetchConfig`, so the plugin's `JsonRpcFetch` goes
   away.
6. `@aztec-labs/kv-store`: export the interface conformance suites, so a third-party store tests
   against the same cases as Aztec's.
7. A signerless send (`NO_FROM`) that batches calls through the MultiCallEntrypoint, so a sponsor
   that needs no signature, such as SponsoredFPC, pays for a batch without the account's signature.

zk.money (our packages):

8. `ObsidionWallet.sendTx`: an option to prove and return the `Tx` without submitting it. The plugin
   gets this today by building the wallet over a node proxy whose `sendTx` holds the tx and throws.
9. front-core: export `kvBackend`, and let `setupSipaDiscovery` run without `scans` when
   `historical` is set.
10. `@obsidion/contracts`: let a front name the artifacts it may load, which drops the 11.9 MB of
    artifacts no plugin flow runs.
11. `createNode` takes a `JsonRpcFetch`; `loadTeeSigner` takes a viem public client without a cast.
12. sdk: the announcement of a self-derived SIPA, for any fee payment method. The web wallet's is in
    wallet-features and ClaimFPC only, so the plugin builds it from public sdk and front-core
    exports.

Kohaku:

13. `Storage`: delete and a batched write, or a blob API, so a host does not rewrite its whole file
    for each journal entry.
14. `Host`: an optional signer or WebAuthn prompt capability, as Privacy Pools' `EnvelopeSigner` is
    for its notes.
15. Publish ESM that Node can load.

## Draft issue for the Kohaku maintainers

> **Would you accept an L2 privacy plugin that proves on the device?**
>
> We build zk.money, a private wallet for stablecoins on Aztec through Oxide's bridge. We have a
> working spike of zk.money as a Kohaku plugin. On testnet, an account whose keys come from the
> Kohaku keystore shields, reads its private balance and unshields to L1 through the plugin, and
> `balance` runs on mainnet through only what the host provides. Before we go further, we want to
> know whether a plugin of this shape fits Kohaku.
>
> How it maps to the plugin interface:
>
> - `prepareShield` returns an ERC-20 transfer to a stealth deposit address: the account's own,
>   derived from its keys, or one that a resolver issues for a zk.money name. A relayer sweeps it
>   into the recipient's private L2 balance. Nothing else happens on L1.
> - `prepareUnshield` returns a private operation that is a proven Aztec transaction. The
>   broadcaster sends it to an Aztec node, and a relayer releases the withdrawal on L1. The user
>   pays no L1 gas.
> - `balance` reads a private execution environment (PXE) that syncs notes from an Aztec node.
>
> How it differs from Privacy Pools and Tornado Cash:
>
> 1. **Proving on the device.** The client proves each private operation in WASM. The page loads 0.7
>    MB gzip with the plugin. The first proof loads about 4 MB gzip of prover, up to 14 MB gzip of
>    kernel circuits (a transaction uses a few of them), up to 6.5 MB gzip of contract artifacts,
>    and downloads a 20 MB proving key (CRS). Would you bundle a plugin of this size with the SDK,
>    or should it be a separate package that a wallet installs?
> 2. **State size.** The private state is small (about 30 KB for a new account), but the PXE keeps
>    about 16 MB of contract artifacts in its store today. We are working to move those out. Is
>    there a size limit you expect a plugin to keep in `host.storage`? Would you add a delete and a
>    batched write to `Storage`?
> 3. **Passkey signing.** zk.money accounts are signed by a passkey (WebAuthn P-256), and the
>    account key derives from the passkey's PRF output, so existing users open their account with no
>    new seed. The host has no way to prompt today, so the plugin takes the prompt as a parameter.
>    Would you take an optional signer or WebAuthn capability on `Host`? The plugin also derives an
>    account from `deriveAt` under purpose 31339, which is portable with the mnemonic and needs no
>    prompt but has no user verification of its own. Is that purpose free to use?
> 4. **Workers and WASM.** The prover and the circuit simulator load WASM and can use workers. Is
>    there a policy for plugins that need them, given that a wallet may run plugin code in an
>    isolated worker or iframe?
> 5. **A third-party attestation service.** Each private operation is co-signed by Oxide's TEE
>    service over HTTP. It will go through `host.network.fetch` once the client takes one.
>
> We can share the spike and its measurements, and we would maintain the plugin.

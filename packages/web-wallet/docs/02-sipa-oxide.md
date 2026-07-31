---
title: ENS SIPA accounts and the oxide TEE
---

# ENS SIPA accounts and the oxide TEE

**Derisking question:** how does the ENS SIPA account system work, including the oxide TEE
attestation we'll need to use as a second auth factor?

**Answer:** SIPA (**Segregated Incoming Payment Address**) is oxide's live deposit system — an
ENS-CCIP name registry plus counterfactual stealth L1 addresses plus an AWS-Nitro-TEE-guarded
token portal, all vendored under `vendor/oxide/`. The TEE is not a login factor: it is a
**per-spend co-signature** on every oxide-token operation, obtained over an HPKE-sealed RPC and
verified in-circuit on L2 and by the portal on L1. The whole client stack is platform-agnostic TS
(viem + `fetch` + WebCrypto) and runs in a browser unchanged.

Beware the retired generation: `docs/bridge/ens-resolution.md` and anything mentioning
`ens-gateway` / `bridge-relayer` / `ObsidionStealthResolver` / `TEEPortal` describe the
decommissioned CREATE2-stealth stack. The authoritative specs are
`vendor/oxide/engineering-design-docs/{sipa,oxide,relayer}.md` and DESIGN.md §2.4/§3.4.4.

## 1. Name registration (the "account")

The oxide `Registry` (`vendor/oxide/l1-contracts/src/periphery/Registry.sol`) is simultaneously
the user registry, the ENSIP-10 resolver, and the SIPA CREATE2 predictor.

- `userSignup` (`Registry.sol:322`) stores
  `User { nameHash, l2Address, rollupVersion, stealthPublicKey (secp256k1), resolver }`.
- Every claim needs a `DomainAuth`: an EIP-712 `NameClaim(nameHash, userAddress, nonce, deadline)`
  signature by the `domainOwner` (`Registry.sol:75, 307-318`) — this is what **our**
  `account-service` signs (see [X-signup §1](./01-x-signup.md#1-the-existing-tag-claim-rail-reference));
  binding `userAddress` makes it front-run-proof.
- `userByNameHash` is the availability/resolution read; nameHash is one-way (no reverse lookup).

## 2. Deposit lifecycle (SIPA)

Stealth crypto (spec `sipa.md:18-39`; pure-TS mirrors in
`packages/front-core/src/core/services/deposits/sipa/stealth.ts`, written on `@noble/curves`
precisely so they run outside Node — browser-safe):

- `sharedSecret = ECDH-ish(recipientPub, resolverPriv, day, nonce)`; `recipientHash =
  sha256ToField("OXIDE_BRIDGE_V1\0" ‖ messageSecret ‖ recipientL2)` (`stealth.ts:113`).
- Each SIPA is an ERC-1167 clone (`SIPA.sol`) with
  `{recipientHash, recoveryAddress, rollupVersion, depositPool, depositFeeStore}` baked in;
  CREATE2 deployer is the Registry; offline mirror `computeSIPAAddress`
  (`front-core/.../sipa/sipaAddress.ts:53`).

Flow:

1. Sender resolves `alice.<ensDomain>` via standard ERC-3668 CCIP-Read — `Registry.resolve` →
   `OffchainLookup(resolverGatewayUrl)` → gateway returns a **Honk proof** →
   `Registry.resolveWithProof` verifies the proof on-chain and returns a fresh single-use SIPA
   address (`Registry.sol:174-240`). Client: `resolveSipaAddress`
   (`packages/sdk/src/services/sipaResolve.ts:27`) — viem's `ccipRead` drives the HTTP leg, so
   this is browser-native. The resolver is **not trusted for correctness** (proof-checked), only
   weakly for liveness.
2. Sender does a plain ERC-20 transfer to that address. No L1 gas or secrets for the recipient.
3. Oxide's resolver-service watches funding and broadcasts a `SIPANote` on L2
   (`sipa_broadcaster_contract/src/main.nr:22`); oxide's relayer atomically deploys + sweeps the
   SIPA into `Pool.tippedDeposit` (fee deducted) → `OxidePortal.deposit(recipientHash, amount)`
   (`OxidePortal.sol:253`) → L1→L2 message.
4. **Recipient lazy-claims**: the PXE discovers the note (the broadcaster's L2 account must be
   registered as a PXE sender + the Publisher artifact registered — `setupSipaDiscovery`,
   `packages/front-core/src/oxide/sipaDiscovery.ts:72`), derives the SIPA address offline,
   reads the L1 `Sweep` event for inbox index + net amount, then
   `TokenService.claimSweptDeposit` runs the `store_unclaimed_deposit` **utility simulation** —
   no tx, no gas, no proving; the next transfer/withdraw absorbs it on-chain.

Withdrawals: `TokenService.exitToL1Private` burns L2 balance and emits a public withdrawal log;
oxide's hosted relayer finalizes permissionlessly through `Pool.processWithdrawals*` →
`OxidePortal.withdraw`. The client only *watches*: `WithdrawalTrackingService` (front-core) polls
`OxidePortal.$isWithdrawalSpent(withdrawalId)` — trustless in liveness.

## 3. The TEE (what "second auth factor" actually means here)

Every spend of an oxide-token note requires a **TEE co-signature** in addition to the Aztec ZK
proof — defense-in-depth, "compromise both to steal funds" (`oxide.md:7`). The enclave is a
stateless AWS Nitro Enclave; PCR0 (code measurement) is owner-allow-listed on the portal, then the
approval power is renounced.

Client protocol (all reusable TS):

1. `loadTeeSigner(enclaveUrl, portal, viemClient)`
   (`packages/sdk/src/services/teeOperation.ts:104`) → `RemoteTeeSigner.connect`
   (`vendor/oxide/yarn-project/oxide-client/src/remote_signer.ts:86`): fetch the live
   attestation, derive the enclave's eth address from its attested secp256k1 key, and
   cross-check against the **on-chain binding** (`portal.getTeeBinding` + `isPcr0Approved`).
   Note the documented trade-off (`teeOperation.ts:90-94`): the client does *not* re-verify the
   full Nitro COSE_Sign1 chain — the register-time on-chain verification is the integrity root.
2. All subsequent RPCs are HPKE-sealed (RFC 9180, DHKEM P-256, AES-128-GCM — WebCrypto) to the
   enclave's P-256 key; transport is plain `fetch` (`remote_signer.ts:203`).
3. `signTokenOperation` returns per-note signatures, required nullifiers, TEE notes, and
   withdrawal message hashes; the SDK attaches them as capsules plus a trailing `publish_da` call
   (`buildTeeOperation`, `teeOperation.ts:324-579`). The L2 token contract re-verifies everything
   in-circuit (`oxide_token_contract/src/validation.nr:101-248`); the L1 portal `ecrecover`s the
   withdrawal co-signature (`OxidePortal.sol:310, 833`).

Wallet wiring: `createOxideTeeSignerSource` (`packages/front-core/src/tee/teeSignerSource.ts:47`,
explicitly environment-agnostic) reads `{portal, enclaveUrl}` from the oxide env-registry manifest
and re-fires on manifest rolls; `useAsset` (`front-core/src/hooks/useAsset.ts:126-190`)
background-connects and injects the signer into `TokenService`/`PaylinkService`.

## 4. Production vs sandbox

| Component | Production | Sandbox |
| --- | --- | --- |
| Relayer (sweeps + withdrawal finalization) | oxide-hosted | `packages/backend/oxide-relayer/run.sh` (vendored, `--allow-unprofitable`) |
| Resolver/CCIP gateway | oxide-hosted | `packages/backend/resolver-service/run.sh` (real proving, pinned circuit) |
| TEE enclave | real Nitro, real `NitroValidator` | `packages/backend/mock-oxide-tee` (real runtime, `MockNitroValidator`, re-registered each boot) |
| account-service | **Obsidion-hosted** | local, `IS_TEST_MODE` App-Attest bypass |
| Addresses | oxide env-registry manifests (`dev.json`/`staging.json`, stream `v4`) | `deploySandboxOxide.ts` → `/oxide/sandbox.json` |

## 5. Web-wallet integration checklist

Reusable unchanged: `RemoteTeeSigner`/`loadTeeSigner`/`buildTeeOperation`,
`createOxideTeeSignerSource`, `useAsset` and the other front-core hooks, `resolveSipaAddress` +
`predictSIPA`, the pure stealth crypto (`stealth.ts`, `sipaAddress.ts`, `recoverySignature.ts`),
`SIPADepositStore` / `WithdrawalTrackingService` / `BridgeActivityFeed` (need only a web
`IStorageAdapter`), and the discovery/claim orchestration logic (`setupSipaDiscovery`,
`syncSipaDeposits` — `packages/front-core/src/oxide/`, pure over injected collaborators).

Web-specific seams:

1. **PXE in the browser** — the flows sit on standard PXE/node interfaces; the web wallet runs the
   WASM PXE + bb.js (see [reuse survey](./06-code-reuse.md)).
2. **Enclave reachability** — the enclave sends no CORS headers; the web wallet reaches it
   same-origin via a proxy (`/svc/enclave` in `vite.config.ts`) and production fronts it behind
   the app origin the same way. The deposit rail needs no such proxy: it derives its own address
   and publishes it on L2, so no resolver gateway is dialled from the browser.
3. **account-service gating from a browser** — the X-session credential replaces App Attest; see
   [X-signup §3](./01-x-signup.md#3-the-decided-web-flow).
4. Manifest handling: reuse `extractOxideEnvTuple` (`@obsidion/core/oxide`) + the profile
   selection; the attestation triple `enclaveUrl ↔ portal ↔ pcr0` must always come from one
   manifest read (DESIGN.md §3.2.1).

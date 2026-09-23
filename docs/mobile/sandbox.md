# Mobile Sandbox Guide

This guide brings up the mobile app against a local Aztec sandbox with the same Oxide manifest shape the app uses on hosted environments.

> **Mobile cannot send L2 transactions against a sandbox brought up from this tree.** `obsidionFPC` is excluded from the default contract build, and `getDefaultSendOptions` resolves its address before it consults any fee provider — so `SimulatorFeeProvider` is unreachable and every mobile-originated L2 transaction fails with `FeeUnavailableError`, `EXPO_PUBLIC_USE_SPONSOR_FPC=true` and a funded `sponsorFPC` notwithstanding. Boot and onboarding still work — onboarding is an L1 ERC-4337 flow through account-service and its own L1 paymaster, independent of any Aztec FPC. Sends, paylink creation, and withdrawals do not. Deposit flows are not covered by this note either way; verify them against the deposit sections below rather than assuming. Mobile is deprioritized pending a replacement FPC — see [Fee sponsorship](../fees/fpc.md#1-obsidionfpc-mobile-app-attest-sponsorship).

## Prereqs

- `pnpm` dependencies installed from the repo root.
- `anvil` available with Odyssey/P-256 support.
- `aztec` CLI available for the repo's pinned Aztec version.
- Mobile native packages already built if you plan to run iOS (`pnpm --prefix packages/mobile setup` or the narrower native build steps from [QUICKSTART.md](./QUICKSTART.md)).

Run commands below from the repo root unless noted.

## Start L1 and Aztec

Use port `8545` for Anvil — the default, matching CI and every sandbox env default in this repo, so nothing needs an explicit RPC-URL override. Start Anvil *before* Aztec, and run Aztec as `ANVIL_PORT=8546 aztec start --local-network --l1-rpc-urls http://127.0.0.1:8545`: the flag points the node at your Odyssey Anvil, and `ANVIL_PORT` parks the bare Anvil Aztec always spawns anyway so it can't shadow yours (see the embedded-Anvil trap in Troubleshooting).

```sh
anvil --odyssey --host 0.0.0.0 --port 8545 --chain-id 31337
```

In a second terminal:

```sh
aztec start --local-network --l1-rpc-urls http://127.0.0.1:8545
```

Aztec should still use `127.0.0.1`, but a physical phone reaches the L1 RPC through the Mac's LAN IP after `set-device-ip.sh` rewrites `localhost`. If Anvil is already running on `127.0.0.1` and you do not want to wipe state, keep it running and forward the LAN socket instead:

```sh
socat TCP-LISTEN:8545,bind=<LAN-IP>,fork,reuseaddr TCP:127.0.0.1:8545
```

Wait until the node responds:

```sh
curl -s -X POST http://localhost:8080 \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","method":"node_getNodeInfo","params":[],"id":1}'
```

## Deploy Local Oxide Stack

Deploy and configure the local Oxide-owned contracts, then write the generated sandbox manifest and service env files:

```sh
pnpm --prefix packages/tooling/sandbox-env oxide:sandbox:deploy
```

This writes:

- `packages/backend/config-service/generated/oxide/sandbox.json` for `/oxide/sandbox.json` (schema 4, one entry per portal, label `sandbox`; the sandbox relayer and the sandbox profile pin the portal written to `oxide-relayer/.env.sandbox` as `OXIDE_PORTAL`).
- A `.env.sandbox` beside each local service that reads one (account-service, and the sandbox-env stand-ins).
- Local registry fallback slots for older readers.
- A local Oxide `Registry` resolver record owned by the relayer key, matching the manifest pool, deposit fee store, resolver gateway URL, and deterministic resolver-service L2 sender account.
- A node-published (not just PXE-registered) canonical `SponsoredFPC`, at the same deterministic address every consumer computes locally. `aztec start --local-network` never node-publishes it, unlike the stock Aztec sandbox — but resolver-service's SIPA broadcaster builds its own ephemeral PXE and resolves the FPC via `node.getContract`, so a PXE-only registration isn't visible to it; without the node-level publish, every funded SIPA fails to broadcast with `SponsoredFPC instance not registered at 0x...`.

These are per-sandbox outputs. `sandbox.json` is gitignored and should not be committed.

If you deployed before this fix landed and already have a running sandbox you don't want to redeploy, publish just the FPC in place:

```sh
pnpm --prefix packages/tooling/sandbox-env oxide:sandbox:publish-fpc
```

Then restart `resolver-service` (it caches a failed init attempt and won't retry on its own; see Troubleshooting).

## Deploy Obsidion Sandbox Registry Contracts

Deploy Obsidion's own contracts into the local sandbox registry — `sponsorFPC`, `oidcKeyRegistry`, and `claimFpc`. The run always walks the whole contract graph, fee-juice funding included — there is no per-contract scoping and no force flag; the on-chain inventory decides what actually deploys.

```sh
pnpm --prefix packages/tooling/sandbox-env deploy:contracts
```

The command writes its manifest-slice envelope to `packages/tooling/l2-contracts-deployer/.deploy-state/sandbox/manifest-slice.json` — per-sandbox output, gitignored.

The deploy's `fund:*` steps top up `sponsorFPC` (and the other FPCs) with fee-juice whenever a balance is below threshold, so no separate funding pass exists. That balance serves backend-originated spending; the app cannot reach `sponsorFPC` as a fee payer (see the note at the top of this guide).

Re-run the full deploy whenever Anvil/Aztec restarts — idempotency is against the chain (addresses are deterministic in artifact, config, and slot, and the on-chain inventory decides what deploys), so a fresh chain redeploys everything and a live one no-ops. The app reads addresses from the sandbox config profile, which is generated from the deploy's envelope — after a fresh deploy, regenerate it (`pnpm --prefix packages/backend/config-service generate:sandbox --envelope <that envelope>`, or just re-run the launcher, which does it every run); config-service re-reads the document per request, so no service restart or app rebuild is needed beyond that.

## Start Backend Services

Start the local services the mobile app expects, deploying the sandbox oxide stack first if it hasn't been deployed yet:

```sh
scripts/dev-env/start-servers-sandbox.sh
```

The launcher starts:

- `config-service` on `8083` (the generated sandbox profile + the oxide manifest at `/oxide/sandbox.json`)
- `account-service` on `5060`
- `resolver-service` on `5070` (the CCIP deposit-address gateway + SIPA watcher)
- `oxide-relayer` (sweeps funded SIPAs into the portal; deposits-only by default)

This is enough for the full SIPA deposit path: account onboarding, tag registration, deposit-address resolution, and a funded SIPA getting swept to an L2 credit — no enclave required. Pass `--with-enclave` to additionally start the mock TEE/enclave on `5071` and register it on-chain, which is required for withdrawals and any TEE-signed L2 operation (the relayer then runs `deposits,withdrawals` instead of `deposits` alone):

```sh
scripts/dev-env/start-servers-sandbox.sh --with-enclave
```

Pass `--force-deploy` to redeploy the oxide stack even if the generated oxide manifest already exists (e.g. after restarting Anvil/Aztec from a clean state — a fresh L1 has none of the previously-deployed contracts, so the old manifest is stale and every service will fail to reach them).

Every launcher run verifies the committed `resolver_circuit` pin (`scripts/build-oxide-resolver-circuit.sh`, idempotent on the vendor sha — the pinned vk + verifier are committed, so it checks their consistency rather than compiling); the first run additionally does a one-time out-of-tree yarn build for `resolver-service` and `oxide-relayer` (see `packages/tooling/sandbox-env/oxide-relayer/run.sh`'s header comment for why — a pnpm/yarn dual `@aztec/foundation` realm breaks `instanceof` checks at runtime). The mock enclave itself needs no such build: `@oxide/tee-enclave` is already pnpm-buildable (`scripts/build-oxide-tee.mjs`) and `tee-proxy` has zero runtime dependencies, so both run directly via `tsx` in the same realm as the rest of the backend.

**Enclave identity is not persistent.** `EnclaveSession.create()` mints fresh keys every boot, so the launcher registers the enclave fresh on every `--with-enclave` run — restarting the mock enclave always requires re-registration, and there is nothing to "resume": if registration fails partway (attestation staged on L1 but the L2 consume didn't land), the launcher kills and restarts the enclave once (fresh keys sidestep the `AlreadyRegistered` revert a same-key retry would hit) before giving up and exiting.

**Registration uses `MockNitroValidator`, not real Nitro attestation.** The mock enclave's attestation is a flat, unsigned `PCR0(48) || userData(32)` byte concatenation — no COSE signing, no CBOR, no cert chain — because `MockNitroValidator` ignores attestation content entirely and reads pre-configured pointers set via `setRegistrationPtrs` immediately before `registerTee` (mirroring oxide's own Foundry test precedent, `OxidePortalBase.t.sol`'s `_registerSigner`). This is a deliberate sandbox-only parity trade-off: real Nitro attestation-signature verification is exercised by oxide's own e2e/staging, not here. The manifest's `pcr0` field is informational only (a raw value copied by `parseDeployment`); on-chain approval uses a hash computed at registration time from the same value, not the manifest's copy directly.

**The app wires a TEE signer for sandbox the same way it does for testnet/mainnet** — from the manifest's `portal`/`enclaveUrl` tuple via `createOxideTeeSignerSource`, no network-specific branching. Physical-device reachability is handled by an injected `transformEnclaveUrl` hook (mobile's `toDeviceUrl`) that rewrites `localhost` to the LAN IP before connecting — a no-op on the simulator or without `EXPO_PUBLIC_DEV_MACHINE_IP` set. Without `--with-enclave`, there's nothing at `enclaveUrl` to connect to, so the TEE-signed operations (withdrawals, any `oxide-client submit()`-routed flow) simply aren't available; deposits and plain sends don't need it.

Smoke the local endpoints:

```sh
curl -s http://localhost:8083/health
curl -s http://localhost:8083/profiles/sandbox.json
curl -s http://localhost:8083/oxide/sandbox.json
curl -s http://localhost:5060/health
curl -s http://localhost:5070/health
curl -s http://localhost:5071/health   # --with-enclave only
```

## Fund a SIPA Deposit Address

MetaMask does not need a local custom network for sandbox smoke. After the app shows a SIPA deposit
address, mint local L1 sandbox tokens and transfer them to that SIPA from the sandbox-env helper:

```sh
pnpm --prefix packages/tooling/sandbox-env oxide:sandbox:fund-sipa --sipa 0xSipaAddress --amount 1000
```

The helper reads `config-service/generated/oxide/sandbox.json` (pass `--manifestPath` for another band's file),
uses the local `TestERC20`, checks the configured SIPA deposit-fee floor, mints to the local
token-owner EOA, and transfers to the SIPA address. `resolver-service` and `oxide-relayer` (started
by the launcher above) discover and sweep it automatically — no enclave needed for deposits.

The sandbox L2 has no continuous sequencer — a block is only produced when a tx lands in one — so
after transferring, the helper itself polls the SIPA's L1 balance for the relayer's sweep while
driving L2 blocks forward with filler txs, then advances a few more so the resulting L1→L2 credit
message becomes consumable, all before exiting. Without this, the deposit can sit "discovered but
not credited" indefinitely once the sequencer goes idle. Pass `--skipBlockAdvance` to skip this and
return immediately after the L1 transfer, or `--aztecNodeUrl` to point at a non-default node.

## Configure Mobile Env

In `packages/mobile/wallet-mobile/.env`, use sandbox values like:

```sh
EXPO_PUBLIC_NETWORK=sandbox
EXPO_PUBLIC_NODE_URL_SANDBOX=http://localhost:8080
EXPO_PUBLIC_L1_RPC_URL_SANDBOX=http://localhost:8545

EXPO_PUBLIC_CONFIG_PROFILE_URL=http://localhost:8083/profiles/sandbox.json
EXPO_PUBLIC_CONFIG_EXPECTED_PROFILE_ID=sandbox
EXPO_PUBLIC_ACCOUNT_SERVICE_URL=http://localhost:5060
EXPO_PUBLIC_ACCOUNT_SERVICE_TEST_MODE=true

# `local` dials config-service's /oxide/sandbox.json; no manifest URL needed.
EXPO_PUBLIC_OXIDE_ENV=local
EXPO_PUBLIC_ALLOW_DEV_MANIFEST_IN_RELEASE=true

EXPO_PUBLIC_USE_SPONSOR_FPC=true
```

For a physical device, run the helper that detects the Mac's LAN IP and writes
`EXPO_PUBLIC_DEV_MACHINE_IP` into `.env`:

```sh
packages/mobile/wallet-mobile/scripts/set-device-ip.sh
```

The helper currently reads the `en0` interface. If your active network is on another interface, set
`EXPO_PUBLIC_DEV_MACHINE_IP` manually to the Mac's reachable LAN IP.

Restart Metro after editing `.env` or running the helper; Expo inlines `EXPO_PUBLIC_*` values at bundle start.

`EXPO_PUBLIC_ACCOUNT_SERVICE_TEST_MODE=true` is the mobile-side half of the local account-service `IS_TEST_MODE=true`: it registers a dummy account-service key and skips native App Attest assertions. Leave it `false` for testnet/staging.

`EXPO_PUBLIC_USE_SPONSOR_FPC=true` selects `SimulatorFeeProvider` in `FeeServiceContext` instead of the App-Attest SponsorZk flow. It is auto-true on the simulator (`IS_SIMULATOR`). It does not currently make sends work: the provider it selects is never reached, because `getDefaultSendOptions` requires an `obsidionFPC` address first and the sandbox profile carries none. Every send fails with `FeeUnavailableError: feeService-not-configured` before any signing prompt, with or without the flag.

## Run the App

From the mobile app workspace:

```sh
cd packages/mobile/wallet-mobile
pnpm start --reset-cache
```

Then run the iOS app from Xcode or:

```sh
npx expo run:ios --device
```

Native proving is representative only in a Release build. The sandbox manifest release guard requires `EXPO_PUBLIC_ALLOW_DEV_MANIFEST_IN_RELEASE=true` for local smokes; never set that in an EAS or production profile.

## Smoke Checklist

All of the following are confirmed working end-to-end on-device, in this order:

- Aztec node returns `node_getNodeInfo`.
- `config-service` serves `/profiles/sandbox.json` and `/oxide/sandbox.json`.
- Mobile boots with `EXPO_PUBLIC_NETWORK=sandbox`.
- Account onboarding reaches local `account-service` and completes (needs the account-service signup quota raised for repeat runs — see Troubleshooting).
- Tag claim/registration succeeds against the local Oxide `Registry`.
- Token balance/load path resolves the local Oxide token from the manifest.
- The on-device `Couldn't resolve your deposit address` error clears and a SIPA address renders (needs `resolver-service`, started by the launcher).
- A SIPA funded via `oxide:sandbox:fund-sipa` sweeps to an L2 credit (needs `oxide-relayer`, started by the launcher, and `sponsorFPC`'s canonical `SponsoredFPC` node-published — both handled automatically by a fresh `oxide:sandbox:deploy`).
- An L2 send, paylink creation ("Create Link"), and TEE-signed withdrawals all fail at fee resolution with `FeeUnavailableError` — see the note at the top of this guide. Everything up to the fee call, including enclave registration under `--with-enclave`, is unaffected.

## Troubleshooting

If the app cannot reach local services on a device, rerun
`packages/mobile/wallet-mobile/scripts/set-device-ip.sh`, verify `EXPO_PUBLIC_DEV_MACHINE_IP`, and
re-fetch `http://<LAN-IP>:8083/oxide/sandbox.json` from the device network. If only L1 RPC fails,
check `http://<LAN-IP>:8545`; Anvil must be bound to `0.0.0.0` or forwarded with `socat`.

If `pnpm oxide:sandbox:deploy` fails during account-service configuration, restart Anvil and Aztec from a clean state and rerun the deploy script.

If a sponsored userOp (e.g. onboarding) fails on-chain (the client's receipt poll reports `reverted on-chain`) and the revert decodes to `Registry__DomainAuthExpired()`, Anvil's block timestamp has drifted ahead of real wall-clock time — a long-running sandbox instance can drift by an hour or more (Anvil's clock only ever moves forward, so this can't self-correct without restarting Anvil and losing all deployed state). account-service signs the domain auth's deadline against `Date.now()` with a `OXIDE_ACCOUNT_DOMAIN_VALIDITY_WINDOW_SECONDS`-second window (default `3600`); once the drift exceeds that window every fresh signature is born already-expired. Compare Anvil's latest block timestamp against `date +%s` to confirm the drift, then relaunch account-service with a wider window, e.g. `OXIDE_ACCOUNT_DOMAIN_VALIDITY_WINDOW_SECONDS=21600` (comfortably above the drift, with room to grow for the rest of the session).

If the resolver-service's SIPA watcher logs `broadcast failed ... SponsoredFPC instance not registered` on every retry even after publishing the FPC (`oxide:sandbox:publish-fpc` above), restart resolver-service — its broadcaster caches a failed init attempt (`initPromise ??= this.init()`) and will keep retrying against the same missing state forever rather than re-checking.

If a backend-originated L2 transaction fails with `Insufficient fee payer balance`, `sponsorFPC`'s fee-juice balance ran dry — re-run `pnpm --prefix packages/tooling/sandbox-env deploy:contracts` (its `fund:*` steps refill any FPC below threshold; see "Deploy Obsidion Sandbox Registry Contracts") and retry. This is an Aztec L2 error: an L1 ERC-4337 userOp failure is a separate path, funded through the L1 paymaster. An app send never reaches it either — it stops earlier at fee resolution.

If tapping "Create Link" (paylink) fails with `Payment service not initialized`, `oidcKeyRegistry` never deployed successfully — `usePaylinkEmail`'s `PaylinkService` construction is gated on `oidcKeyRegistryAddress` resolving, and it silently stays `null` forever if the contract isn't node-visible (no error surfaces in the UI; check the served sandbox profile's `oidcKeyRegistry` entry at `http://localhost:8083/profiles/sandbox.json`, or just redeploy — it's idempotent). This gate blocks both email *and* direct paylink creation, since the confirm handler checks it before branching. A deploy re-run re-checks `oidcKeyRegistry`. Note that paylink creation cannot currently complete regardless, since it is an L2 transaction — see the note at the top of this guide.

If the on-device `Couldn't resolve your deposit address` error persists on a physical device even though `set-device-ip.sh` ran and other services (account-service, the manifest fetch) are reachable, the resolver gateway URL is not the culprit `toDeviceUrl` normally rewrites: viem's CCIP-read pulls the gateway URL straight from the Registry's on-chain `OffchainLookup` revert (set at deploy time, hardcoded to `localhost`), not from the manifest's `resolverGatewayUrl` field. `resolver-service`'s own request log staying empty while everything else looks reachable is the tell. This is handled by a dedicated, sandbox-only `ccipRead.request` hook on the deposit-resolve `publicClient` (`useSIPADepositFlow.ts`) that rewrites the returned URLs through `toDeviceUrl` before the gateway fetch — it's a no-op on the simulator and on testnet/mainnet (real remote gateway URLs have no `localhost` to rewrite).

If enclave registration (or any other L1→L2 message wait — a deposit sweep, a withdrawal) times out with no other symptom — the L1 read/writes all succeed, addresses match, the chain is visibly producing new blocks — Aztec may have embedded its own Anvil instead of using yours. Always start the Odyssey Anvil on `8545` *before* Aztec, then run Aztec with `--l1-rpc-urls http://127.0.0.1:8545`. `aztec start --local-network` embeds its own Anvil on `127.0.0.1:8545` regardless of `--l1-rpc-urls` — that flag redirects the node, not the spawn — and that embedded Anvil is a plain, non-Odyssey chain, so P-256 gasless flows (onboarding) fail with `AA23`. Whether it steals the port is platform-dependent: on linux its bind fails against your already-bound Anvil, but on macOS a `127.0.0.1` bind wins over a `0.0.0.0` one, so it shadows yours silently. Pass `ANVIL_PORT=8546` to park it elsewhere (this is what `scripts/dev-env/sandbox-up.sh` does). Because Anvil's deployer and genesis state are deterministic, a stack deployed against the embedded chain can even produce contract addresses that match a prior deployment, which reads like a code bug rather than an environment mismatch. Confirm by checking the deployed portal's `INBOX()` against `node_getNodeInfo`'s `l1ContractAddresses.inboxAddress`.

A send failing before any passkey prompt with `FeeUnavailableError: ... feeService-not-configured` is the expected outcome for every mobile send here; no configuration or redeploy changes it. See the note at the top of this guide.

If Release mode crashes on the manifest guard, confirm `EXPO_PUBLIC_ALLOW_DEV_MANIFEST_IN_RELEASE=true` is set only in the local `.env` used for the smoke build.

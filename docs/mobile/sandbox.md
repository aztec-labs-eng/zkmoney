# Mobile Sandbox Guide

This guide brings up the mobile app against a local Aztec sandbox with the same Oxide manifest shape the app uses on hosted environments. Full mobile end-to-end smoke — onboarding, SIPA deposit, an L2 send, and paylink creation — is confirmed working on-device following the steps below.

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
pnpm --prefix packages/backend oxide:sandbox:deploy
```

This writes:

- `packages/backend/address-registry/sandbox.json` for `/oxide/sandbox.json`.
- `packages/backend/*/.env.sandbox` files consumed by local services.
- Local registry fallback slots for older readers.
- A local Oxide `Registry` resolver record owned by the relayer key, matching the manifest pool, deposit fee store, resolver gateway URL, and deterministic resolver-service L2 sender account.
- A node-published (not just PXE-registered) canonical `SponsoredFPC`, at the same deterministic address every consumer computes locally. `aztec start --local-network` never node-publishes it, unlike the stock Aztec sandbox — but resolver-service's SIPA broadcaster builds its own ephemeral PXE and resolves the FPC via `node.getContract`, so a PXE-only registration isn't visible to it; without the node-level publish, every funded SIPA fails to broadcast with `SponsoredFPC instance not registered at 0x...`.

These are per-sandbox outputs. `sandbox.json` is gitignored and should not be committed.

If you deployed before this fix landed and already have a running sandbox you don't want to redeploy, publish just the FPC in place:

```sh
pnpm --prefix packages/backend oxide:sandbox:publish-fpc
```

Then restart `resolver-service` (it caches a failed init attempt and won't retry on its own; see Troubleshooting).

## Deploy Obsidion Sandbox Registry Contracts

Deploy Obsidion's own contracts into the local sandbox registry — `sponsorFPC`, `obsidionFPC`, `oidcKeyRegistry`, and the rest of the default set (see the deploy script's own `--help` for the full list). Omit `--includes` to deploy everything; that is the supported path for sandbox, not a narrower `--includes sponsorFPC`, because the app needs more than just `sponsorFPC` to function (see below).

```sh
GOOGLE_CLIENT_ID_SANDBOX=local-sandbox-google-client-id \
EMAIL_REGISTRY_URL_SANDBOX=http://localhost:5010/email \
pnpm --prefix packages/backend run:deploy -n sandbox --version 0.0.2
```

The command writes local sandbox addresses to `packages/backend/address-registry/deployed-contracts.json`. Those addresses are per-sandbox output and should not be committed.

**`sponsorFPC` needs real fee-juice before anything downstream will work.** Sandbox's `sponsorFPC` deploy path (unlike testnet/mainnet) never bridges fee-juice into the contract it deploys, so it starts with a zero balance. That's silently fine until something tries to *spend* through it as a fee payer — which is nearly everything: `obsidionFPC`'s own deploy uses it, `oidcKeyRegistry`'s deploy uses it, and (once `EXPO_PUBLIC_USE_SPONSOR_FPC=true` is set) every L2 send from the app uses it. All of those fail identically with `Insufficient fee payer balance` until it's topped up. Fund it once after any fresh `sponsorFPC` deploy:

```sh
pnpm --prefix packages/backend sandbox:fund-sponsor-fpc
```

This bridges + claims fee-juice into the already-deployed `sponsorFPC`, paid via the canonical `SponsoredFPC` (free/unlimited in sandbox) — takes a few seconds. If you deploy with `--includes sponsorFPC` (or any subset that redeploys it) after this, re-run the funding step; a fresh `sponsorFPC` address always starts at zero.

Re-run the full deploy whenever Anvil/Aztec restarts — each contract's own staleness check (`node.getContract` against its recorded address) detects a dead registry entry from a prior chain and deploys fresh automatically, without needing `--force` (which `sponsorFPC` specifically ignores; see the script's own comment on limited per-sandbox fee-juice supply — this is also why funding is a separate step rather than baked into deploy). `address-registry` re-reads `deployed-contracts.json` from disk on every request, so a fresh deploy takes effect immediately with no service restart — the addresses are fetched by the app at runtime, not baked into the JS bundle, so a plain retry (no rebuild) picks them up.

## Start Backend Services

Start the local services the mobile app expects, deploying the sandbox oxide stack first if it hasn't been deployed yet:

```sh
scripts/dev-env/start-servers-sandbox.sh
```

The launcher starts:

- `address-registry` on `8082`
- `email-registry` on `5010`
- `fees` on `5040`
- `account-service` on `5060`
- `resolver-service` on `5070` (the CCIP deposit-address gateway + SIPA watcher)
- `oxide-relayer` (sweeps funded SIPAs into the portal; deposits-only by default)

This is enough for the full SIPA deposit path: account onboarding, tag registration, deposit-address resolution, and a funded SIPA getting swept to an L2 credit — no enclave required. Pass `--with-enclave` to additionally start the mock TEE/enclave on `5071` and register it on-chain, which is required for withdrawals and any TEE-signed L2 operation (the relayer then runs `deposits,withdrawals` instead of `deposits` alone):

```sh
scripts/dev-env/start-servers-sandbox.sh --with-enclave
```

Pass `--force-deploy` to redeploy the oxide stack even if `address-registry/sandbox.json` already exists (e.g. after restarting Anvil/Aztec from a clean state — a fresh L1 has none of the previously-deployed contracts, so the old manifest is stale and every service will fail to reach them).

account-service enforces a per-device signup quota (`OXIDE_ACCOUNT_SIGNUP_QUOTA_PER_DEVICE`, default `3`) as a Sybil backstop; the count lives in Postgres and so persists across account-service and Anvil restarts. Repeated onboarding from one device — each smoke run claims a fresh tag — exhausts it after three distinct names, and the next signup fails with `429 per-device signup quota exceeded`. Raise it for repeated smoke testing by prefixing the launcher; neither `.env.sandbox` nor `account-service/.env` sets the quota, so the inherited value flows straight through to account-service:

```sh
OXIDE_ACCOUNT_SIGNUP_QUOTA_PER_DEVICE=100000 scripts/dev-env/start-servers-sandbox.sh --with-enclave
```

Every launcher run verifies the committed `resolver_circuit` pin (`scripts/build-oxide-resolver-circuit.sh`, idempotent on the vendor sha — the pinned vk + verifier are committed, so it checks their consistency rather than compiling); the first run additionally does a one-time out-of-tree yarn build for `resolver-service` and `oxide-relayer` (see `packages/backend/oxide-relayer/run.sh`'s header comment for why — a pnpm/yarn dual `@aztec/foundation` realm breaks `instanceof` checks at runtime). The mock enclave itself needs no such build: `@oxide/tee-enclave` is already pnpm-buildable (`scripts/build-oxide-tee.mjs`) and `tee-proxy` has zero runtime dependencies, so both run directly via `tsx` in the same realm as the rest of the backend.

**Enclave identity is not persistent.** `EnclaveSession.create()` mints fresh keys every boot, so the launcher registers the enclave fresh on every `--with-enclave` run — restarting the mock enclave always requires re-registration, and there is nothing to "resume": if registration fails partway (attestation staged on L1 but the L2 consume didn't land), the launcher kills and restarts the enclave once (fresh keys sidestep the `AlreadyRegistered` revert a same-key retry would hit) before giving up and exiting.

**Registration uses `MockNitroValidator`, not real Nitro attestation.** The mock enclave's attestation is a flat, unsigned `PCR0(48) || userData(32)` byte concatenation — no COSE signing, no CBOR, no cert chain — because `MockNitroValidator` ignores attestation content entirely and reads pre-configured pointers set via `setRegistrationPtrs` immediately before `registerTee` (mirroring oxide's own Foundry test precedent, `OxidePortalBase.t.sol`'s `_registerSigner`). This is a deliberate sandbox-only parity trade-off: real Nitro attestation-signature verification is exercised by oxide's own e2e/staging, not here. The manifest's `pcr0` field is informational only (a raw value copied by `extractOxideEnvTuple`); on-chain approval uses a hash computed at registration time from the same value, not the manifest's copy directly.

**The app wires a TEE signer for sandbox the same way it does for testnet/mainnet** — from the manifest's `portal`/`enclaveUrl` tuple via `createOxideTeeSignerSource`, no network-specific branching. Physical-device reachability is handled by an injected `transformEnclaveUrl` hook (mobile's `toDeviceUrl`) that rewrites `localhost` to the LAN IP before connecting — a no-op on the simulator or without `EXPO_PUBLIC_DEV_MACHINE_IP` set. Without `--with-enclave`, there's nothing at `enclaveUrl` to connect to, so the TEE-signed operations (withdrawals, any `oxide-client submit()`-routed flow) simply aren't available; deposits and plain sends don't need it.

Smoke the local endpoints:

```sh
curl -s http://localhost:8082/health
curl -s http://localhost:8082/addresses/latest.json
curl -s http://localhost:8082/oxide/sandbox.json
curl -s http://localhost:5010/health
curl -s http://localhost:5040/health
curl -s http://localhost:5060/health
curl -s http://localhost:5070/health
curl -s http://localhost:5071/health   # --with-enclave only
```

## Fund a SIPA Deposit Address

MetaMask does not need a local custom network for sandbox smoke. After the app shows a SIPA deposit
address, mint local L1 sandbox tokens and transfer them to that SIPA from the backend helper:

```sh
pnpm --prefix packages/backend oxide:sandbox:fund-sipa --sipa 0xSipaAddress --amount 1000
```

The helper reads `address-registry/sandbox.json` or `http://localhost:8082/oxide/sandbox.json`,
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

EXPO_PUBLIC_EMAIL_REGISTRY_URL=http://localhost:5010/email
EXPO_PUBLIC_ADDRESS_REGISTRY_URL=http://localhost:8082/addresses/latest.json
EXPO_PUBLIC_ACCOUNT_SERVICE_URL=http://localhost:5060
EXPO_PUBLIC_ACCOUNT_SERVICE_TEST_MODE=true

EXPO_PUBLIC_OXIDE_ENV=local
EXPO_PUBLIC_OXIDE_VERSION=v4
EXPO_PUBLIC_OXIDE_MANIFEST_URL=http://localhost:8082/oxide/sandbox.json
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

`EXPO_PUBLIC_USE_SPONSOR_FPC=true` is required on a physical device — it is unrelated to account-service and gates a completely different fee path: Aztec-native L2 send fees. Without it, `FeeServiceContext` tries the real App-Attest SponsorZk flow (testnet/mainnet-only; sandbox runs no attestation-gated fee-sponsor service), enrollment never reaches `"enrolled"`, and every send fails immediately with `FeeUnavailableError: feeService-not-configured` before any signing prompt appears. The flag is auto-true on the simulator (`IS_SIMULATOR`), which is why this only bites on-device. Setting it routes fee payment through the simple `sponsorFPC` deployed above instead.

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
- `address-registry` serves `/oxide/sandbox.json`.
- Mobile boots with `EXPO_PUBLIC_NETWORK=sandbox`.
- Account onboarding reaches local `account-service` and completes (needs the account-service signup quota raised for repeat runs — see Troubleshooting).
- Tag claim/registration succeeds against the local Oxide `Registry`.
- Token balance/load path resolves the local Oxide token from the manifest.
- The on-device `Couldn't resolve your deposit address` error clears and a SIPA address renders (needs `resolver-service`, started by the launcher).
- A SIPA funded via `oxide:sandbox:fund-sipa` sweeps to an L2 credit (needs `oxide-relayer`, started by the launcher, and `sponsorFPC`'s canonical `SponsoredFPC` node-published — both handled automatically by a fresh `oxide:sandbox:deploy`).
- An L2 send reaches signing, proving, and submission, and lands on-chain (needs `EXPO_PUBLIC_USE_SPONSOR_FPC=true`, `obsidionFPC` deployed, and `sponsorFPC` funded — see "Deploy Obsidion Sandbox Registry Contracts").
- Paylink creation ("Create Link") succeeds (needs `oidcKeyRegistry` deployed — same fee-payer dependency as above).
- With `--with-enclave`: a withdrawal or other TEE-signed send completes (needs the mock enclave registered on-chain; the app now wires the sandbox TEE signer the same way as testnet/mainnet, from the manifest's `enclaveUrl`).

## Troubleshooting

If the app cannot reach local services on a device, rerun
`packages/mobile/wallet-mobile/scripts/set-device-ip.sh`, verify `EXPO_PUBLIC_DEV_MACHINE_IP`, and
re-fetch `http://<LAN-IP>:8082/oxide/sandbox.json` from the device network. If only L1 RPC fails,
check `http://<LAN-IP>:8545`; Anvil must be bound to `0.0.0.0` or forwarded with `socat`.

If `pnpm oxide:sandbox:deploy` fails during account-service configuration, restart Anvil and Aztec from a clean state and rerun the deploy script.

If onboarding fails with `429 per-device signup quota exceeded`, the device has hit account-service's per-device signup cap (`OXIDE_ACCOUNT_SIGNUP_QUOTA_PER_DEVICE`, default `3`). The count is stored in Postgres and survives service and Anvil restarts, so a plain restart won't clear it — relaunch with the quota raised (see "Start Backend Services").

If a sponsored userOp (e.g. onboarding) fails with `502 sponsored op reverted on-chain` and the on-chain revert decodes to `Registry__DomainAuthExpired()`, Anvil's block timestamp has drifted ahead of real wall-clock time — a long-running sandbox instance can drift by an hour or more (Anvil's clock only ever moves forward, so this can't self-correct without restarting Anvil and losing all deployed state). account-service signs the domain auth's deadline against `Date.now()` with a `OXIDE_ACCOUNT_DOMAIN_VALIDITY_WINDOW_SECONDS`-second window (default `3600`); once the drift exceeds that window every fresh signature is born already-expired. Compare Anvil's latest block timestamp against `date +%s` to confirm the drift, then relaunch account-service with a wider window, e.g. `OXIDE_ACCOUNT_DOMAIN_VALIDITY_WINDOW_SECONDS=21600` (comfortably above the drift, with room to grow for the rest of the session).

If the resolver-service's SIPA watcher logs `broadcast failed ... SponsoredFPC instance not registered` on every retry even after publishing the FPC (`oxide:sandbox:publish-fpc` above), restart resolver-service — its broadcaster caches a failed init attempt (`initPromise ??= this.init()`) and will keep retrying against the same missing state forever rather than re-checking.

If a contract deploy (`obsidionFPC`, `oidcKeyRegistry`, or anything else run via `pnpm run:deploy -n sandbox`) or an on-chain userOp fails with `Insufficient fee payer balance`, `sponsorFPC` has a zero fee-juice balance — run `pnpm --prefix packages/backend sandbox:fund-sponsor-fpc` (see "Deploy Obsidion Sandbox Registry Contracts") and retry. This is the most common blocker after a fresh deploy, since `sponsorFPC`'s sandbox deploy path never funds itself and nearly everything downstream spends through it.

If tapping "Create Link" (paylink) fails with `Payment service not initialized`, `oidcKeyRegistry` never deployed successfully — `usePaylinkEmail`'s `PaylinkService` construction is gated on `oidcKeyRegistryAddress` resolving, and it silently stays `null` forever if the contract isn't node-visible (no error surfaces in the UI; check `packages/backend/address-registry/deployed-contracts.json`'s `oidcKeyRegistry.address.sandbox` field, or just redeploy — it's idempotent). This gate blocks both email *and* direct paylink creation, since the confirm handler checks it before branching. Almost always caused by the same `Insufficient fee payer balance` issue above — fund `sponsorFPC` first, then redeploy `oidcKeyRegistry`.

If the on-device `Couldn't resolve your deposit address` error persists on a physical device even though `set-device-ip.sh` ran and other services (account-service, the manifest fetch) are reachable, the resolver gateway URL is not the culprit `toDeviceUrl` normally rewrites: viem's CCIP-read pulls the gateway URL straight from the Registry's on-chain `OffchainLookup` revert (set at deploy time, hardcoded to `localhost`), not from the manifest's `resolverGatewayUrl` field. `resolver-service`'s own request log staying empty while everything else looks reachable is the tell. This is handled by a dedicated, sandbox-only `ccipRead.request` hook on the deposit-resolve `publicClient` (`useSIPADepositFlow.ts`) that rewrites the returned URLs through `toDeviceUrl` before the gateway fetch — it's a no-op on the simulator and on testnet/mainnet (real remote gateway URLs have no `localhost` to rewrite).

If enclave registration (or any other L1→L2 message wait — a deposit sweep, a withdrawal) times out with no other symptom — the L1 read/writes all succeed, addresses match, the chain is visibly producing new blocks — Aztec may have embedded its own Anvil instead of using yours. Always start the Odyssey Anvil on `8545` *before* Aztec, then run Aztec with `--l1-rpc-urls http://127.0.0.1:8545`. `aztec start --local-network` embeds its own Anvil on `127.0.0.1:8545` regardless of `--l1-rpc-urls` — that flag redirects the node, not the spawn — and that embedded Anvil is a plain, non-Odyssey chain, so P-256 gasless flows (onboarding) fail with `AA23`. Whether it steals the port is platform-dependent: on linux its bind fails against your already-bound Anvil, but on macOS a `127.0.0.1` bind wins over a `0.0.0.0` one, so it shadows yours silently. Pass `ANVIL_PORT=8546` to park it elsewhere (this is what `scripts/dev-env/sandbox-up.sh` does). Because Anvil's deployer and genesis state are deterministic, a stack deployed against the embedded chain can even produce contract addresses that match a prior deployment, which reads like a code bug rather than an environment mismatch. Confirm by checking the deployed portal's `INBOX()` against `node_getNodeInfo`'s `l1ContractAddresses.inboxAddress`.

If a send fails before any passkey prompt with `FeeUnavailableError: ... feeService-not-configured`, `EXPO_PUBLIC_USE_SPONSOR_FPC=true` is missing from the on-device `.env` (see "Configure Mobile Env") — the app fell through to the real App-Attest SponsorZk flow, which sandbox cannot serve. This needs a rebuild, not just a Metro restart. If the flag is already set and this still fires, `obsidionFPC` is stale or undeployed (see "Deploy Obsidion Sandbox Registry Contracts") — no rebuild needed for that case, a redeploy is picked up immediately over HTTP. If the send instead fails *after* signing/proving, at final submission, with `Insufficient fee payer balance`, see the dedicated entry above — that's `sponsorFPC` needing funding, not this.

If Release mode crashes on the manifest guard, confirm `EXPO_PUBLIC_ALLOW_DEV_MANIFEST_IN_RELEASE=true` is set only in the local `.env` used for the smoke build.

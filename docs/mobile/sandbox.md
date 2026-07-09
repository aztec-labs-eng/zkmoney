# Mobile Sandbox Guide

This guide brings up the mobile app against a local Aztec sandbox with the same Oxide manifest shape the app uses on hosted environments. Full mobile end-to-end smoke is still pending, so treat this as the current reference path and update the checklist once the first device run is confirmed.

## Prereqs

- `pnpm` dependencies installed from the repo root.
- `anvil` available with Odyssey/P-256 support.
- `aztec` CLI available for the repo's pinned Aztec version.
- Mobile native packages already built if you plan to run iOS (`pnpm --prefix packages/mobile setup` or the narrower native build steps from [QUICKSTART.md](./QUICKSTART.md)).

Run commands below from the repo root unless noted.

## Start L1 and Aztec

Use port `8555` for Anvil. The normal `8545` port is easy to collide with, and the sandbox env defaults in this repo now point at `8555`.

```sh
anvil --odyssey --host 0.0.0.0 --port 8555 --chain-id 31337
```

In a second terminal:

```sh
aztec start --local-network --l1-rpc-urls http://127.0.0.1:8555
```

Aztec should still use `127.0.0.1`, but a physical phone reaches the L1 RPC through the Mac's LAN IP after `set-device-ip.sh` rewrites `localhost`. If Anvil is already running on `127.0.0.1` and you do not want to wipe state, keep it running and forward the LAN socket instead:

```sh
socat TCP-LISTEN:8555,bind=<LAN-IP>,fork,reuseaddr TCP:127.0.0.1:8555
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

These are per-sandbox outputs. `sandbox.json` is gitignored and should not be committed.

## Deploy Obsidion Sandbox Registry Contracts

Deploy Obsidion's custom `sponsorFPC` into the local sandbox registry. The deployer uses Aztec's canonical sandbox SponsoredFPC only as the temporary fee payer; the address written to `deployed-contracts.json` is Obsidion's custom `sponsorFPC`, matching testnet/mobile artifact expectations.

```sh
GOOGLE_CLIENT_ID_SANDBOX=local-sandbox-google-client-id \
EMAIL_REGISTRY_URL_SANDBOX=http://localhost:5010/email \
pnpm --prefix packages/backend run:deploy -n sandbox --version 0.0.2 --includes sponsorFPC
```

The command writes local sandbox addresses to `packages/backend/address-registry/deployed-contracts.json`. Those addresses are per-sandbox output and should not be committed.

## Start Backend Services

Start the local services the mobile app expects, deploying the sandbox oxide stack first if it hasn't been deployed yet:

```sh
packages/mobile/wallet-mobile/scripts/start-servers-sandbox.sh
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
packages/mobile/wallet-mobile/scripts/start-servers-sandbox.sh --with-enclave
```

Pass `--force-deploy` to redeploy the oxide stack even if `address-registry/sandbox.json` already exists (e.g. after restarting Anvil/Aztec from a clean state — a fresh L1 has none of the previously-deployed contracts, so the old manifest is stale and every service will fail to reach them).

The first `--with-enclave` run compiles `resolver_circuit`'s proving artifacts (`scripts/build-oxide-resolver-circuit.sh`, idempotent — skipped on later runs unless the vendored circuit changed) and, separately, does a one-time out-of-tree yarn build for `resolver-service` and `oxide-relayer` (see `packages/backend/oxide-relayer/run.sh`'s header comment for why — a pnpm/yarn dual `@aztec/foundation` realm breaks `instanceof` checks at runtime). The mock enclave itself needs no such build: `@oxide/tee-enclave` is already pnpm-buildable (`scripts/build-oxide-tee.mjs`) and `tee-proxy` has zero runtime dependencies, so both run directly via `tsx` in the same realm as the rest of the backend.

**Enclave identity is not persistent.** `EnclaveSession.create()` mints fresh keys every boot, so the launcher registers the enclave fresh on every `--with-enclave` run — restarting the mock enclave always requires re-registration, and there is nothing to "resume": if registration fails partway (attestation staged on L1 but the L2 consume didn't land), the launcher kills and restarts the enclave once (fresh keys sidestep the `AlreadyRegistered` revert a same-key retry would hit) before giving up and exiting.

**Registration uses `MockNitroValidator`, not real Nitro attestation.** The mock enclave's attestation is a flat, unsigned `PCR0(48) || userData(32)` byte concatenation — no COSE signing, no CBOR, no cert chain — because `MockNitroValidator` ignores attestation content entirely and reads pre-configured pointers set via `setRegistrationPtrs` immediately before `registerTee` (mirroring oxide's own Foundry test precedent, `OxidePortalBase.t.sol`'s `_registerSigner`). This is a deliberate sandbox-only parity trade-off: real Nitro attestation-signature verification is exercised by oxide's own e2e/staging, not here. The manifest's `pcr0` field is informational only (a raw value copied by `extractOxideEnvTuple`); on-chain approval uses a hash computed at registration time from the same value, not the manifest's copy directly.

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
uses the local `OxideTestERC20`, checks the configured SIPA deposit-fee floor, mints to the local
token-owner EOA, and transfers to the SIPA address. `resolver-service` and `oxide-relayer` (started
by the launcher above) discover and sweep it automatically — no enclave needed for deposits.

## Configure Mobile Env

In `packages/mobile/wallet-mobile/.env`, use sandbox values like:

```sh
EXPO_PUBLIC_NETWORK=sandbox
EXPO_PUBLIC_NODE_URL_SANDBOX=http://localhost:8080
EXPO_PUBLIC_L1_RPC_URL_SANDBOX=http://localhost:8555

EXPO_PUBLIC_EMAIL_REGISTRY_URL=http://localhost:5010/email
EXPO_PUBLIC_ADDRESS_REGISTRY_URL=http://localhost:8082/addresses/latest.json
EXPO_PUBLIC_ACCOUNT_SERVICE_URL=http://localhost:5060
EXPO_PUBLIC_ACCOUNT_SERVICE_TEST_MODE=true

EXPO_PUBLIC_OXIDE_ENV=local
EXPO_PUBLIC_OXIDE_VERSION=v4
EXPO_PUBLIC_OXIDE_MANIFEST_URL=http://localhost:8082/oxide/sandbox.json
EXPO_PUBLIC_ALLOW_DEV_MANIFEST_IN_RELEASE=true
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

- Aztec node returns `node_getNodeInfo`.
- `address-registry` serves `/oxide/sandbox.json`.
- Mobile boots with `EXPO_PUBLIC_NETWORK=sandbox`.
- Account onboarding reaches local `account-service`.
- Tag claim/registration succeeds against the local Oxide `Registry`.
- Token balance/load path resolves the local Oxide token from the manifest.
- Send flow reaches proving/submission.
- The on-device `Couldn't resolve your deposit address` error clears and a SIPA address renders (needs `resolver-service`, started by the launcher).
- A SIPA funded via `oxide:sandbox:fund-sipa` sweeps to an L2 credit (needs `oxide-relayer`, started by the launcher).
- With `--with-enclave`: a withdrawal or other TEE-signed send completes (needs the mock enclave registered on-chain).

Pending validation: full mobile device E2E has not yet been confirmed on this branch.

## Troubleshooting

If the app cannot reach local services on a device, rerun
`packages/mobile/wallet-mobile/scripts/set-device-ip.sh`, verify `EXPO_PUBLIC_DEV_MACHINE_IP`, and
re-fetch `http://<LAN-IP>:8082/oxide/sandbox.json` from the device network. If only L1 RPC fails,
check `http://<LAN-IP>:8555`; Anvil must be bound to `0.0.0.0` or forwarded with `socat`.

If `pnpm oxide:sandbox:deploy` fails during account-service configuration, restart Anvil and Aztec from a clean state and rerun the deploy script.

If enclave registration (or any other L1→L2 message wait — a deposit sweep, a withdrawal) times out with no other symptom — the L1 read/writes all succeed, addresses match, the chain is visibly producing new blocks — check that Aztec was started with `--l1-rpc-urls http://127.0.0.1:8555` pointed at the Anvil you actually deployed against. Running bare `aztec start --local-network` (no `--l1-rpc-urls`) spins up its own embedded Anvil on `127.0.0.1:8545` instead, completely disconnected from a separately-started `:8555` Anvil. Because Anvil's default deployer and genesis state are deterministic, a stack deployed against the wrong instance can still produce contract addresses that happen to match a prior deployment, which makes this easy to misdiagnose as a code bug rather than an environment mismatch: `curl -s -X POST http://localhost:8555 -d '{"jsonrpc":"2.0","method":"eth_chainId","params":[],"id":1}'` failing, or the deployed portal's `INBOX()` not matching `node_getNodeInfo`'s `l1ContractAddresses.inboxAddress`, both confirm the disconnect.

If Release mode crashes on the manifest guard, confirm `EXPO_PUBLIC_ALLOW_DEV_MANIFEST_IN_RELEASE=true` is set only in the local `.env` used for the smoke build.

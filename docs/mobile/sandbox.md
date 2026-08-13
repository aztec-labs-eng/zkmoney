# Mobile Sandbox Guide

This guide runs the mobile app against a local Aztec sandbox that uses the same Oxide manifest structure as hosted environments. The steps validate onboarding, a SIPA deposit, an L2 send, and paylink creation on a physical device.

## Prerequisites

- `pnpm` dependencies installed from the repo root.
- `anvil` available with Odyssey/P-256 support.
- `aztec` CLI available for the repo's pinned Aztec version.
- Mobile native packages already built if you plan to run iOS (`pnpm --prefix packages/mobile setup` or the narrower native build steps from [QUICKSTART.md](./QUICKSTART.md)).

Run commands below from the repo root unless noted.

## Start L1 and Aztec

Use port `8545` for Anvil. This matches CI and the sandbox environment defaults, so no explicit RPC URL override is required.

Start Anvil *before* Aztec. Run Aztec as `ANVIL_PORT=8546 aztec start --local-network --l1-rpc-urls http://127.0.0.1:8545`. The `--l1-rpc-urls` option points the node to the Odyssey Anvil. `ANVIL_PORT=8546` assigns Aztec's additional plain Anvil process to another port so it cannot take precedence over the Odyssey Anvil. See the embedded Anvil conflict in Troubleshooting.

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
- A node-published, not only PXE-registered, canonical `SponsoredFPC` at the deterministic address that every consumer computes locally. Unlike the standard Aztec sandbox, `aztec start --local-network` does not publish it to the node. The resolver service's SIPA broadcaster creates its own temporary PXE and resolves the FPC through `node.getContract`, which does not return a PXE-only registration. Without node publication, every funded SIPA fails to broadcast with `SponsoredFPC instance not registered at 0x...`.

These are per-sandbox outputs. `sandbox.json` is gitignored and should not be committed.

If the sandbox was deployed before this fix and should not be redeployed, publish only the FPC:

```sh
pnpm --prefix packages/backend oxide:sandbox:publish-fpc
```

Then restart `resolver-service`. It caches a failed initialization attempt and does not retry by itself. See Troubleshooting.

## Deploy Obsidion Sandbox Registry Contracts

Deploy Obsidion's own contracts into the local sandbox registry — `sponsorFPC`, `obsidionFPC`, `oidcKeyRegistry`, and the rest of the default set (see the deploy script's own `--help` for the full list). Omit `--includes` to deploy everything; that is the supported path for sandbox, not a narrower `--includes sponsorFPC`, because the app also requires other contracts (see below).

```sh
GOOGLE_CLIENT_ID_SANDBOX=local-sandbox-google-client-id \
pnpm --prefix packages/backend run:deploy -n sandbox --version 0.0.2
```

The command writes local sandbox addresses to `packages/backend/address-registry/deployed-contracts.json`. Those addresses are per-sandbox output and should not be committed.

**`sponsorFPC` requires fee juice before dependent deployments and transactions can run.** Unlike the testnet and mainnet deployment paths, the sandbox path does not bridge fee juice into the new contract, so its initial balance is zero.

The zero balance causes no error until the contract pays a fee. The `obsidionFPC` deployment, `oidcKeyRegistry` deployment, and every app L2 send with `EXPO_PUBLIC_USE_SPONSOR_FPC=true` use it. Each operation fails with `Insufficient fee payer balance` until `sponsorFPC` is funded. Fund it after every new `sponsorFPC` deployment:

```sh
pnpm --prefix packages/backend sandbox:fund-sponsor-fpc
```

This command bridges and claims fee juice into the deployed `sponsorFPC`. The canonical `SponsoredFPC`, which is free and unlimited in sandbox, pays for the transaction. If a later command redeploys `sponsorFPC`, run the funding command again because every new address starts with a zero balance.

Run the full deployment again after Anvil or Aztec restarts. Each contract checks its recorded address with `node.getContract`, detects an address from the previous chain, and deploys a new instance without `--force`. `sponsorFPC` ignores `--force`; the script comment explains the limited sandbox fee-juice supply. Funding remains a separate step from deployment.

`address-registry` reads `deployed-contracts.json` from disk on every request, so a new deployment takes effect without restarting the service. The app fetches addresses at runtime instead of including them in the JavaScript bundle, so retrying requires no rebuild.

## Start Backend Services

Start the local services required by the mobile app. Deploy the sandbox oxide stack first if it has not been deployed yet:

```sh
scripts/dev-env/start-servers-sandbox.sh
```

The launcher starts:

- `address-registry` on `8082`
- `account-service` on `5060`
- `resolver-service` on `5070` (the CCIP deposit-address gateway + SIPA watcher)
- `oxide-relayer` (sweeps funded SIPAs into the portal; deposits-only by default)

This is enough for the full SIPA deposit path: account onboarding, tag registration, deposit-address resolution, and a funded SIPA getting swept to an L2 credit — no enclave required. Pass `--with-enclave` to additionally start the mock TEE/enclave on `5071` and register it on-chain, which is required for withdrawals and any TEE-signed L2 operation (the relayer then runs `deposits,withdrawals` instead of `deposits` alone):

```sh
scripts/dev-env/start-servers-sandbox.sh --with-enclave
```

Pass `--force-deploy` to redeploy the oxide stack even if `address-registry/sandbox.json` already exists (e.g. after restarting Anvil/Aztec from a clean state — a fresh L1 has none of the previously-deployed contracts, so the old manifest is stale and every service will fail to reach them).

Every launcher run verifies the committed `resolver_circuit` pin with `scripts/build-oxide-resolver-circuit.sh`. The pinned verification key and verifier are committed, so the command checks consistency instead of compiling.

The first run also performs a one-time Yarn build outside the workspace for `resolver-service` and `oxide-relayer`. The header comment in `packages/backend/oxide-relayer/run.sh` explains why: loading separate pnpm and Yarn instances of `@aztec/foundation` breaks `instanceof` checks at runtime. The mock enclave does not need this build. `@oxide/tee-enclave` builds with pnpm through `scripts/build-oxide-tee.mjs`, and `tee-proxy` has no runtime dependencies. Both run through `tsx` in the same runtime instance as the rest of the backend.

**Enclave identity is not persistent.** `EnclaveSession.create()` generates new keys on each startup, so every `--with-enclave` run registers a new enclave. Restarting the mock enclave requires registration again. If registration stops after L1 attestation but before L2 consumption, the launcher restarts the enclave once. The new keys avoid the `AlreadyRegistered` error that a same-key retry would produce. If the second attempt fails, the launcher exits.

**Registration uses `MockNitroValidator`, not real Nitro attestation.** The mock enclave attestation is an unsigned `PCR0(48) || userData(32)` byte sequence. It has no COSE signature, CBOR encoding, or certificate chain. `MockNitroValidator` ignores the attestation content and reads pointers configured by `setRegistrationPtrs` immediately before `registerTee`. This matches the Oxide Foundry test in `OxidePortalBase.t.sol` (`_registerSigner`).

Real Nitro attestation signature verification is tested in Oxide end-to-end and staging environments, not in this sandbox. The manifest's `pcr0` field is informational. On-chain approval uses a hash computed during registration from the same value, not the manifest field directly.

**The app configures a sandbox TEE signer in the same way as testnet and mainnet.** `createOxideTeeSignerSource` reads the manifest's `portal` and `enclaveUrl` values without a network-specific branch. The injected `transformEnclaveUrl` function (`toDeviceUrl` on mobile) replaces `localhost` with the LAN IP for a physical device. It makes no change on a simulator or when `EXPO_PUBLIC_DEV_MACHINE_IP` is not set.

Without `--with-enclave`, no service listens at `enclaveUrl`, so TEE-signed operations such as withdrawals are unavailable. Deposits and ordinary sends do not require the enclave.

Check the local endpoints:

```sh
curl -s http://localhost:8082/health
curl -s http://localhost:8082/addresses/latest.json
curl -s http://localhost:8082/oxide/sandbox.json
curl -s http://localhost:5060/health
curl -s http://localhost:5070/health
curl -s http://localhost:5071/health   # --with-enclave only
```

## Fund a SIPA Deposit Address

MetaMask does not need a local custom network for sandbox validation. After the app shows a SIPA deposit address, mint local L1 sandbox tokens and transfer them to that SIPA from the backend helper:

```sh
pnpm --prefix packages/backend oxide:sandbox:fund-sipa --sipa 0xSipaAddress --amount 1000
```

The helper reads `address-registry/sandbox.json` or `http://localhost:8082/oxide/sandbox.json`, uses the local `TestERC20`, checks the configured SIPA deposit-fee floor, mints to the local token-owner EOA, and transfers to the SIPA address. `resolver-service` and `oxide-relayer` (started by the launcher above) discover and sweep it automatically. Deposits do not require the enclave.

The sandbox L2 has no continuous sequencer. It produces a block only when a transaction is submitted. After transferring, the helper polls the SIPA's L1 balance for the relayer's sweep while submitting filler transactions to produce L2 blocks. It then produces several more blocks so the resulting L1→L2 credit message becomes consumable before exiting. Without this, the deposit can remain "discovered but not credited" indefinitely when the sequencer is idle. Pass `--skipBlockAdvance` to skip this and return immediately after the L1 transfer, or `--aztecNodeUrl` to point at a non-default node.

## Configure Mobile Env

In `packages/mobile/wallet-mobile/.env`, use sandbox values like:

```sh
EXPO_PUBLIC_NETWORK=sandbox
EXPO_PUBLIC_NODE_URL_SANDBOX=http://localhost:8080
EXPO_PUBLIC_L1_RPC_URL_SANDBOX=http://localhost:8545

EXPO_PUBLIC_ADDRESS_REGISTRY_URL=http://localhost:8082/addresses/latest.json
EXPO_PUBLIC_ACCOUNT_SERVICE_URL=http://localhost:5060
EXPO_PUBLIC_ACCOUNT_SERVICE_TEST_MODE=true

EXPO_PUBLIC_OXIDE_ENV=local
EXPO_PUBLIC_OXIDE_VERSION=v4
EXPO_PUBLIC_OXIDE_MANIFEST_URL=http://localhost:8082/oxide/sandbox.json
EXPO_PUBLIC_ALLOW_DEV_MANIFEST_IN_RELEASE=true

EXPO_PUBLIC_USE_SPONSOR_FPC=true
```

For a physical device, run the helper that detects the Mac's LAN IP and writes `EXPO_PUBLIC_DEV_MACHINE_IP` into `.env`:

```sh
packages/mobile/wallet-mobile/scripts/set-device-ip.sh
```

The helper currently reads the `en0` interface. If your active network is on another interface, set `EXPO_PUBLIC_DEV_MACHINE_IP` manually to the Mac's reachable LAN IP.

Restart Metro after editing `.env` or running the helper; Expo inlines `EXPO_PUBLIC_*` values at bundle start.

`EXPO_PUBLIC_ACCOUNT_SERVICE_TEST_MODE=true` is the mobile-side half of the local account-service `IS_TEST_MODE=true`: it registers a dummy account-service key and skips native App Attest assertions. Leave it `false` for testnet/staging.

`EXPO_PUBLIC_USE_SPONSOR_FPC=true` is required on a physical device. It does not affect account service. It selects the fee provider for Aztec L2 sends.

Without this setting, `FeeServiceContext` selects the App Attest SponsorZk flow, which is available only on testnet and mainnet. The sandbox has no attestation-gated fee sponsor, so enrollment never reaches `"enrolled"` and every send fails with `FeeUnavailableError: feeService-not-configured` before the signing prompt. The simulator enables the setting automatically through `IS_SIMULATOR`; a physical device does not. Enabling it uses the simple `sponsorFPC` deployed above.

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

Native proving performance is representative only in a Release build. The sandbox manifest release check requires `EXPO_PUBLIC_ALLOW_DEV_MANIFEST_IN_RELEASE=true` for local validation. Do not set it in an EAS or production profile.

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
- An L2 send reaches signing, proving, and submission and is included on-chain (needs `EXPO_PUBLIC_USE_SPONSOR_FPC=true`, `obsidionFPC` deployed, and `sponsorFPC` funded — see "Deploy Obsidion Sandbox Registry Contracts").
- Paylink creation ("Create Link") succeeds (needs `oidcKeyRegistry` deployed — same fee-payer dependency as above).
- With `--with-enclave`: a withdrawal or other TEE-signed send completes (needs the mock enclave registered on-chain; the app configures the sandbox TEE signer from the manifest's `enclaveUrl`, as it does on testnet and mainnet).

## Troubleshooting

If the app cannot reach local services on a device, rerun `packages/mobile/wallet-mobile/scripts/set-device-ip.sh`, verify `EXPO_PUBLIC_DEV_MACHINE_IP`, and re-fetch `http://<LAN-IP>:8082/oxide/sandbox.json` from the device network. If only L1 RPC fails, check `http://<LAN-IP>:8545`; Anvil must be bound to `0.0.0.0` or forwarded with `socat`.

If `pnpm oxide:sandbox:deploy` fails during account-service configuration, restart Anvil and Aztec from a clean state and run the deployment script again.

If a sponsored user operation, such as onboarding, reports `reverted on-chain` and decodes to `Registry__DomainAuthExpired()`, compare Anvil's latest block timestamp with `date +%s`. A long-running Anvil instance can be an hour or more ahead of the system clock. Anvil time moves only forward, so restarting it is the only way to correct the clock, but restarting removes the deployed state.

Account service calculates the domain authorization deadline from `Date.now()` and `OXIDE_ACCOUNT_DOMAIN_VALIDITY_WINDOW_SECONDS`, which defaults to `3600`. If the Anvil clock difference exceeds that window, every new signature is already expired. Restart account service with a window larger than the measured difference, for example `OXIDE_ACCOUNT_DOMAIN_VALIDITY_WINDOW_SECONDS=21600`.

If the resolver-service SIPA watcher logs `broadcast failed ... SponsoredFPC instance not registered` after publishing the FPC, restart resolver service. Its broadcaster caches a failed initialization attempt through `initPromise ??= this.init()` and retries with the same missing state instead of checking again.

If a contract deployment or on-chain user operation fails with `Insufficient fee payer balance`, `sponsorFPC` has a zero fee-juice balance. Run `pnpm --prefix packages/backend sandbox:fund-sponsor-fpc` and retry. The sandbox deployment does not fund `sponsorFPC`, and dependent contract deployments and transactions use it as their fee payer.

If "Create Link" fails with `Payment service not initialized`, check `oidcKeyRegistry.address.sandbox` in `packages/backend/address-registry/deployed-contracts.json`. `PaylinkService` construction in `usePaylinkEmail` requires a resolved `oidcKeyRegistryAddress`. If the contract is not visible to the node, the service remains `null` and the UI displays no underlying error. This prevents both email and direct paylink creation because the confirmation handler checks the service before selecting a paylink type.

An insufficient `sponsorFPC` balance commonly causes this deployment failure. Fund `sponsorFPC`, then deploy `oidcKeyRegistry` again. The deployment is idempotent.

If `Couldn't resolve your deposit address` persists on a physical device after running `set-device-ip.sh`, check the resolver-service request log. An empty log while account service and the manifest remain reachable confirms that the device did not reach the resolver gateway.

Viem CCIP Read obtains the gateway URL from the Registry's on-chain `OffchainLookup` error. That URL is set during deployment and contains `localhost`; it does not come from the manifest's `resolverGatewayUrl` field. The sandbox-only `ccipRead.request` function in `useSIPADepositFlow.ts` passes returned URLs through `toDeviceUrl` before fetching the gateway. It makes no change on the simulator or on testnet and mainnet, where the gateway URLs do not contain `localhost`.

If enclave registration or another L1-to-L2 message wait times out while L1 operations succeed, addresses match, and the chain produces blocks, Aztec may be using its own Anvil process. Compare the deployed portal's `INBOX()` with `l1ContractAddresses.inboxAddress` from `node_getNodeInfo`.

Always start the Odyssey Anvil on `8545` before Aztec, then run Aztec with `--l1-rpc-urls http://127.0.0.1:8545`. `aztec start --local-network` also starts a plain Anvil on `127.0.0.1:8545` regardless of `--l1-rpc-urls`. The option configures the node but does not configure the additional Anvil process. The plain Anvil lacks Odyssey support, so P-256 gasless onboarding fails with `AA23`.

On Linux, the second bind fails when the port is already in use. On macOS, a `127.0.0.1` bind can take precedence over a `0.0.0.0` bind. Set `ANVIL_PORT=8546` to assign the additional Anvil to another port, as `scripts/dev-env/sandbox-up.sh` does. Deterministic Anvil state can produce matching contract addresses on the wrong chain, so matching addresses alone do not confirm the environment.

If a send fails before the passkey prompt with `FeeUnavailableError: ... feeService-not-configured`, confirm that the device `.env` contains `EXPO_PUBLIC_USE_SPONSOR_FPC=true`. Without it, the app selects the App Attest SponsorZk flow, which the sandbox does not provide. Changing this setting requires a rebuild, not only a Metro restart.

If the setting is present, deploy `obsidionFPC` again. The app reads the new address over HTTP, so this case does not require a rebuild. If submission fails after signing and proving with `Insufficient fee payer balance`, fund `sponsorFPC` as described above.

If Release mode crashes on the manifest guard, confirm `EXPO_PUBLIC_ALLOW_DEV_MANIFEST_IN_RELEASE=true` is set only in the local `.env` used for the smoke build.

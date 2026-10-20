# Sandbox environment

`@obsidion/sandbox-env` stands up the local sandbox around the Obsidion services: it deploys and configures the Oxide L1 stack, runs the Obsidion contract deploy against it, funds sandbox accounts, and writes the generated manifest and `.env.sandbox` files the services boot from. It also holds the local stand-ins for services Oxide hosts in production — `mock-oxide-tee/`, `resolver-service/` and `oxide-relayer/` (each started through its `run.sh`; none is a workspace member). `pnpm sandbox:up` at the repo root drives all of it; the commands below are its steps.

## Quick start

```bash
cd packages/tooling/sandbox-env

# Deploy/configure the local oxide stack, the sandbox manifest and the generated env files
pnpm oxide:sandbox:deploy

# Deploy Sky savings beside it: the profile's sUSDS asset
pnpm oxide:sandbox:deploy-sky

# Deploy the whole Obsidion contract graph on top of it (funding included)
pnpm deploy:contracts

# Mint local L1 sandbox tokens and transfer them to a SIPA deposit address
pnpm oxide:sandbox:fund-sipa --sipa 0xSipaAddress --amount 1000

# Roll: deploy portal B on the running sandbox, push A into history
pnpm oxide:sandbox:roll-portal
```

## The Oxide stack

`pnpm oxide:sandbox:deploy` deploys and configures the Oxide-owned contracts. It writes the sandbox manifest to `packages/backend/config-service/generated/oxide/sandbox.json` (which config-service serves), a `.env.sandbox` beside each service that reads one, and the local Oxide `Registry` resolver record mobile uses before account-service registration. If every `OXIDE_SANDBOX_*` output env var is already supplied, it skips deployment and only writes config from those addresses.

Each deployment gets its own `TeeRegistry`, which admits the sandbox PCR0 through the shared `MockNitroValidator`, and its own `PortalFactory`. The L2 `OxideToken` is counterfactual: the deploy publishes it for the portal address the factory predicts, then deploys that portal. `scripts/registerSandboxEnclave.ts` registers a running mock enclave on the pinned portal's `TeeRegistry`.

## Local migration setup

Set `AZTEC_NODE_URL` to deploy on an existing destination node. Start that node before `pnpm sandbox:up`. Set `PORT_OFFSET=100` to use account service port 5160, resolver port 5170, and enclave port 5171. The config service stays on port 8083.

Set `OXIDE_SANDBOX_ADOPT_SHARED_FROM` to the source manifest path. Set `OXIDE_SANDBOX_NEW_NAME_CORE=1` to keep the source accounts and token but deploy a new name core. This option deploys a new SIPA factory, resolver, NamePortal, and registration controller. The shared registry then uses the new resolver.

For a fresh DAI-only stack, set `SANDBOX_DAI_ONLY=1`. This skips Sky deployment and avoids creating its enclave configuration. It does not remove Sky from an existing stack.

Start the v5 source with `WS_NUM_HISTORIC_CHECKPOINTS=0` to retain its full history. Drive destination blocks before the upgrade. The two nodes share one Anvil instance, and each generation needs its own enclave. Use the same browser origin for both wallet versions. Keep the source manifest available at a separate endpoint when the main config service switches to v6.

## Sky savings

`pnpm oxide:sandbox:deploy-sky` deploys Sky savings beside the DAI deployment, laid out as staging's: mock USDS, DaiUsds and sUSDS, an sUSDS portal with zk-sUSDS and its Broadcaster, the `SkyWithdrawalExecutor` and the `SkyEscrowFactory`. Its portal comes from its own `PortalFactory` and shares the DAI deployment's `TeeRegistry`. It adds a `sky` entry ahead of the DAI entry, names the factory on the DAI entry, and writes `mock-oxide-tee/.env.sky.sandbox` for Sky's own enclave, which the launcher starts and registers on 5072. `sandbox-up` runs it after the oxide deploy and lists the deployment as the profile's sUSDS asset; the relayer serves both entries.

## The Obsidion contracts

`pnpm deploy:contracts [--version <slot>]` runs [`@obsidion/l2-contracts-deployer`](../l2-contracts-deployer/README.md) against the sandbox. The deployer reads its oxide manifest, portal and domain-owner key from env on every network; this command fills them from the files the oxide deploy wrote, reads `ADMIN_SECRET_KEY` from this package's `.env` (`sandbox-up` generates it), and has the run write its contracts envelope to the deployer's `.deploy-state/sandbox/manifest-slice.json`, from which `pnpm generate:sandbox` in config-service builds the sandbox profile. Other deployer flags pass through.

## Funding

For phone smoke funding, `pnpm oxide:sandbox:fund-sipa --sipa <address> --amount <tokens>` mints the local sandbox DAI (`MintableToken`) to the sandbox token-owner EOA, transfers it to the provided SIPA address, and verifies the amount is above the deposit fee of the manifest forwarding table's deposit row. It uses the generated sandbox manifest to find the token and table addresses, so no MetaMask custom network setup is required. `pnpm oxide:sandbox:fund-resolver` tops up the resolver's L2 account, which pays for every `broadcast_sipa`.

## Portal roll (`pnpm oxide:sandbox:roll-portal`)

Deploys a second oxide portal stack on the **running** sandbox (same ERC20 / registry), appends it to `deployments[]` under its own label (`sandbox-<n>`), writes `sandbox.historic.json` holding portal A alone for a second relayer that still finalizes withdrawals there, and moves the sandbox pin (`OXIDE_PORTAL` in `oxide-relayer/.env.sandbox`) to B. Fund private notes on A **before** rolling — `fund-sipa` / `fund-asserted` read the pinned tuple and would hit B afterwards. Do not re-run `oxide:sandbox:deploy` or restart `mock-oxide-tee`.

B goes on `AZTEC_NODE_URL`'s rollup. On a second rollup (`scripts/destinationRollup.sh`, :8081), the roll also deploys the Obsidion contracts and a NamePortal there, keeps A's profile version beside B's, and runs each relayer against its own portal's node (`--source-node`, default :8080, for A). The [runbook](../../../docs/sandbox-e2e-runbook.md) §6c walks it.

## From scratch

```bash
# Start the chain first
anvil --odyssey --host 0.0.0.0 --port 8545 --chain-id 31337
aztec start --local-network --l1-rpc-urls http://127.0.0.1:8545
# Once the node answers (see below)
curl -s -X POST http://127.0.0.1:8545 -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","method":"anvil_removeBlockTimestampInterval","params":[],"id":1}'

cd packages/tooling/sandbox-env
pnpm oxide:sandbox:deploy
pnpm deploy:contracts
pnpm oxide:sandbox:fund-sipa --sipa 0xSipaAddress --amount 1000
```

Because idempotency is against the chain, a restarted sandbox is handled on the next `deploy:contracts`: the recorded addresses no longer exist, so the whole graph deploys fresh.

## L1 block timestamp interval

The node's L1 deploy gives anvil a block timestamp interval of one Ethereum slot, and under automine every L1 transaction is its own block. A burst of L1 transactions while the sequencer is proposing then moves L1 time out of the slot it built for: the Rollup rejects the propose (`Publishing checkpoint at slot N failed with no error message`), the node rolls the proposed block back, and a PXE anchored on it fails with `Reference block … not found`. `pnpm sandbox:up` and the CI sandbox jobs (`.github/scripts/wait-for-sandbox.sh`) remove the interval once the node answers, and `scripts/destinationRollup.sh` removes it again after rollup 2's deploy, so L1 time follows the wall clock between the sequencer's own slot warps. The removal goes once the Aztec pin moves to a release that stops setting the interval under the local network.

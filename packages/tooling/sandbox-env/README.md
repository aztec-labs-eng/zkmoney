# Sandbox environment

`@obsidion/sandbox-env` stands up the local sandbox around the Obsidion services: it deploys and configures the Oxide L1 stack, runs the Obsidion contract deploy against it, funds sandbox accounts, and writes the generated manifest and `.env.sandbox` files the services boot from. It also holds the local stand-ins for services Oxide hosts in production — `mock-oxide-tee/`, `resolver-service/` and `oxide-relayer/` (each started through its `run.sh`; none is a workspace member). `pnpm sandbox:up` at the repo root drives all of it; the commands below are its steps.

## Quick start

```bash
cd packages/tooling/sandbox-env

# Deploy/configure the local oxide stack (DAI and Sky savings), the sandbox manifest and the generated env files
pnpm oxide:sandbox:deploy

# Deploy the whole Obsidion contract graph on top of it (funding included)
pnpm deploy:contracts

# Mint local L1 sandbox tokens and transfer them to a SIPA deposit address; --asset sUSDS funds the sUSDS row
pnpm oxide:sandbox:fund-sipa --sipa 0xSipaAddress --amount 1000
pnpm oxide:sandbox:fund-sipa --sipa 0xSipaAddress --amount 10 --asset sUSDS

# Roll: deploy portal B on the running sandbox, push A into history
pnpm oxide:sandbox:roll-portal
```

## The Oxide stack

`pnpm oxide:sandbox:deploy` deploys and configures the Oxide-owned contracts. It writes the sandbox manifest to `packages/backend/config-service/generated/oxide/sandbox.json` (which config-service serves), a `.env.sandbox` beside each service that reads one, and the local Oxide `Registry` resolver record mobile uses before account-service registration. If every `OXIDE_SANDBOX_*` output env var is already supplied, it skips deployment and only writes config for the DAI bridge from those addresses.

The manifest has one schema 5 deployment, label `sandbox`, with two bridges: DAI, the fee token that names register in, and Sky savings' sUSDS. Both Portals come from the deployment's one `PortalFactory` and share its `TeeRegistry`, which admits the sandbox PCR0 through the shared `MockNitroValidator`, its L2 Broadcaster, its operation executor and its one mock enclave. Each L2 `OxideToken` is counterfactual: the deploy publishes it for the portal address the factory predicts, then deploys that portal. The fee token's bridge is listed last. `scripts/registerSandboxEnclave.ts` registers a running mock enclave on the `TeeRegistry`, which covers every bridge.

One `ForwardingTable` has a row for each bridge, and every SIPA commits to it. DAI's row lists the deposit, registration and metadata-update intents with no beneficiary fee. sUSDS's row lists the deposit intent with a beneficiary fee of 0.01 sUSDS (`OXIDE_SANDBOX_SKY_BENEFICIARY_FEE`). The table's beneficiary is the stand-in FPC funder, anvil account 1 (`OXIDE_SANDBOX_FEE_BENEFICIARY`), which is also registration fee beneficiary 1. Each row has its own `DepositSubsidy`, and resolver-service watches both tokens.

`OXIDE_SANDBOX_SKY=0` deploys the DAI bridge alone. A deploy that adopts shared contracts (`OXIDE_SANDBOX_ADOPT_SHARED_FROM`) does too, unless `OXIDE_SANDBOX_SKY=1`: Sky makes the DAI mint for its converter, which only the DAI's owner can allow.

## Local migration setup

Complete source signup and funding before deploying the destination. Wait until DAI deposits and Savings deposits settle. For frozen-source tests, freeze every source portal before destination deployment.

Destination deployment updates the shared resolver, registration controller, and resolver operator record. Source signup and registration deposits can fail after those updates.

Set `AZTEC_NODE_URL` to deploy on an existing destination node. Start that node before `pnpm sandbox:up`. Set `PORT_OFFSET=100` to use account service port 5160, resolver port 5170, and enclave port 5171. The config service stays on port 8083.

Set `OXIDE_SANDBOX_ADOPT_SHARED_FROM` to the source manifest path. Set `OXIDE_SANDBOX_NEW_NAME_CORE=1` to keep the source accounts and token but deploy a new name core. This option deploys a new SIPA factory, resolver, NamePortal, and registration controller. The shared registry then uses the new resolver. A source manifest from a build before the add-passkey intent needs this option, or a redeploy of the source at the current pin first: its SIPA factory cannot bless the add-passkey implementation.

For a fresh DAI-only stack, set `SANDBOX_DAI_ONLY=1`. This skips Sky deployment and avoids creating its enclave configuration. It does not remove Sky from an existing stack.

For a v5 source, put the pinned v5 bundle in the destination checkout before you start its wallet. Run `GH_TOKEN=$(gh auth token) pnpm --filter @obsidion/generation-v5 fetch:bundle`. If it exits 2, the release has no bundle for the pinned commit. Then run `aztec-up install 5.2.0` and `pnpm --filter @obsidion/generation-v5 build:bundle`. See [generation-v5](../../generation-v5/README.md).

Start the destination wallet with `REQUIRE_SOURCE_GENERATIONS=true`. The dev server then refuses to start without the pinned bundle. It reads the bundle only at startup, so restart a running server after you fetch or build the bundle. Without the flag, it only warns that the build cannot read Aztec v5 rollups. After login, the import of `generations/v5/index.js` then gets the HTML page and fails with `Failed to fetch dynamically imported module`.

Start the v5 source with `WS_NUM_HISTORIC_CHECKPOINTS=0` to retain its full history. Drive destination blocks before the upgrade. The two nodes share one Anvil instance, and each generation needs its own enclave. Use the same browser origin for both wallet versions. Keep the source manifest available at a separate endpoint when the main config service switches to v6.

## Sky savings

The sUSDS bridge is laid out as staging's: mock USDS, DaiUsds and sUSDS, the sUSDS Portal with zk-sUSDS, the `SkyWithdrawalExecutor` that redeems a withdrawal's shares to DAI, and the `SkyEscrowFactory` that moves funds between the DAI and sUSDS Portals. Like every bridge, the sUSDS bridge deploys its own `PlainWithdrawalExecutor`, which the manifest names as its `plainWithdrawalExecutor` with that executor's subsidy as its `withdrawalSubsidy`. The deployment's `features` entry `fea-sky-<label>` lists the Sky executor and the escrow factory in oxide's shape, with the bridges they bind by role (`sUsds`, `dai`); the wallet reads Savings from it. The profile lists the bridge as its sUSDS asset, and the relayer serves both bridges.

## The Obsidion contracts

`pnpm deploy:contracts [--version <slot>]` runs [`@obsidion/l2-contracts-deployer`](../l2-contracts-deployer/README.md) against the sandbox. The deployer reads its oxide manifest, portal and domain-owner key from env on every network; this command fills them from the files the oxide deploy wrote, with the newest deployment's fee-token bridge as the portal, reads `ADMIN_SECRET_KEY` from this package's `.env` (`sandbox-up` generates it), and has the run write its contracts envelope to the deployer's `.deploy-state/sandbox/manifest-slice.json`, from which `pnpm generate:sandbox` in config-service builds the sandbox profile: an asset for every bridge of that deployment, named by its token's L1 symbol, and the contracts of its features. Other deployer flags pass through.

## Funding

For phone smoke funding, `pnpm oxide:sandbox:fund-sipa --sipa <address> --amount <tokens>` mints the local sandbox DAI (`MintableToken`) to the sandbox token-owner EOA, transfers it to the provided SIPA address, and verifies the amount is above the deposit fee of the manifest forwarding table's deposit row. `--asset sUSDS` funds the sUSDS row instead: it mints mock USDS, approves the vault and deposits it for the SIPA, so the SIPA receives the shares, and checks the amount against the sUSDS row's fee. It uses the generated sandbox manifest to find the token and table addresses, so no MetaMask custom network setup is required. `pnpm oxide:sandbox:fund-resolver` tops up the resolver's L2 account, which pays for every `broadcast_sipa`.

## Holdings CLI

`pnpm holdings <command>` moves a sandbox account's funds between Main and the holdings the sandbox serves. Every command but the two `account` ones runs the wallet's moves engine from `@obsidion/front-core/headless`: the `Moves` service starts and recovers a move, and the engine's settle and replay tasks carry it on, so a move here goes through what a move in the wallet goes through.

| Command | What it does |
| --- | --- |
| `account create [--replace]` | Makes the account and saves its keys. `--replace` drops a saved one first. |
| `account fund --amount <n>` | Mints Main's L1 token and deposits it to the account. |
| `list` | The holdings the account sees: rail, base and held token, and whether moves in are open. |
| `balance [--holding <id>]` | Main's balance, and each holding's shares with what they redeem for. |
| `in --holding <id> --amount <n> [--no-wait]` | Moves `n` of Main's token into the holding. |
| `out --holding <id> --amount <n> [--no-wait]` | Moves `n` of the holding's shares back to Main. |
| `moves` | Every move the account made, newest first, with where it stands. |
| `recover --id <id> [--to <address>]` | Sends a stalled move's funds back on L1, to `--to` or the account's recovery address. |

Every command takes `--account <alias>` (default `default`). Amounts are in whole tokens, with as many decimals as the token has.

`in` and `out` wait for the move to settle and exit 1 when it ends any other way than done. `--no-wait` returns once the burn is mined; the move then settles during later commands, and `moves` shows where it stands. `recover` is refused with `move.noRecovery` until the move's release is spent on L1 and its burn's record carries the withdrawal id, which the session's withdrawal tracker reads on a pass of its own, every 20 seconds.

Every command needs the running sandbox (`pnpm sandbox:up` at the repo root): the config service on 8083 for the profile, the Aztec node and anvil. A move also needs the mock enclave, which co-signs its burn, the relayer, which runs its L1 leg, and the block ticker, without which (`--no-ticker`) its deposit never becomes claimable. `CONFIG_PROFILE_URL` names another profile.

An account's keys, PXE store and engine records live under `.holdings/` in this package. They belong to the chain that made them: `pnpm sandbox:down --wipe` removes them, and `sandbox:up` does when it finds the chain gone. Run one command at a time per account. Two at once each load the records file, and the later save wins.

### Example

A move in on a fresh sandbox, after `pnpm holdings account create` and `pnpm holdings account fund --amount 100`:

```
$ pnpm holdings in --holding fea-sky-sandbox --amount 10
Main: 100 DAI
fea-sky-sandbox: 0 sUSDS, worth 0 DAI
quote: lands 9.673560575091666 sUSDS
  costs 0.326439424908334 DAI, withdrawal fee 0.1 DAI of it
move wdraw_mwav641k_rggxl0dt: pending
move wdraw_mwav641k_rggxl0dt: done
Main: 90 DAI
fea-sky-sandbox: 9.673560575091666 sUSDS, worth 9.673560575091666 DAI
```

It took 38 seconds: the burn is proven and mined on L2, the relayer releases it on L1 and runs the escrow, and the account claims the deposit the escrow made. The sdk prints a few lines of its own before the first balance.

### Tests

`pnpm test` covers the CLI with the argument parser's tests, the commands against the engine's fakes, and the file store against the engine's storage contract. `pnpm test:sandbox` needs the running sandbox and is not part of `pnpm test`. CI runs the same two files, each in an in-process E2E world of its own, with no sandbox: `scripts/run_test.sh packages/tooling/sandbox-env <file>` at the repo root, after `make e2e-world`. They run the account against the engine's account contract (`test/holdings/nodeAccount.sandbox.test.ts`), and the commands' own functions through a move in, a move out, a stalled escrow's recovery and a replay on an empty database (`test/holdings/moves.sandbox.test.ts`). Under `pnpm test:sandbox` with the sandbox down, each file fails where it reads the profile, with `no sandbox config at <url>: is it up?`. The recovery case breaks the sandbox's DAI/USDS converter while it runs and mends it after, so run no other Savings move on the sandbox during the suite.

## Portal roll (`pnpm oxide:sandbox:roll-portal`)

Deploys a second oxide portal stack on the **running** sandbox (same ERC20 / registry), a DAI bridge alone, and appends it to `deployments[]` under its own label (`sandbox-<n>`). Sky savings stays on A's deployment, whose escrow factory is bound to A's DAI Portal. The roll writes `sandbox.historic.json` holding portal A alone for a second relayer that still finalizes withdrawals there, and moves the sandbox pin (`OXIDE_PORTAL` in `oxide-relayer/.env.sandbox`) to B. Fund private notes on A **before** rolling — `fund-sipa` / `fund-asserted` read the pinned tuple and would hit B afterwards. Do not re-run `oxide:sandbox:deploy` or restart `mock-oxide-tee`.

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

`oxide:sandbox:deploy` imports the generated `@oxide/noir-contracts.js` from `vendor/oxide/yarn-project/noir-contracts.js/dest/`. `pnpm build:tooling` does not build it. Step 3 of `packages/tooling/sandbox-env/scripts/dev-env/sandbox-up.sh` extracts Oxide's pinned test contracts, copies the token and Broadcaster artifacts from `pnpm build-contracts`, and generates the bindings. Run `pnpm sandbox:up` once for each checkout and Oxide pin, or run that step by hand. Without it, the deploy fails with `ERR_MODULE_NOT_FOUND` for `Broadcaster.js`.

Because idempotency is against the chain, a restarted sandbox is handled on the next `deploy:contracts`: the recorded addresses no longer exist, so the whole graph deploys fresh.

## L1 block timestamp interval

The node's L1 deploy gives anvil a block timestamp interval of one Ethereum slot, and under automine every L1 transaction is its own block. A burst of L1 transactions while the sequencer is proposing then moves L1 time out of the slot it built for: the Rollup rejects the propose (`Publishing checkpoint at slot N failed with no error message`), the node rolls the proposed block back, and a PXE anchored on it fails with `Reference block … not found`. `pnpm sandbox:up` and the CI sandbox jobs (`.github/scripts/wait-for-sandbox.sh`) remove the interval once the node answers, and `scripts/destinationRollup.sh` removes it again after rollup 2's deploy, so L1 time follows the wall clock between the sequencer's own slot warps. The removal goes once the Aztec pin moves to a release that stops setting the interval under the local network.

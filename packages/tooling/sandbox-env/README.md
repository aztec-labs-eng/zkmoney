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

## Vault holdings

Beside Sky, the deploy adds each vault `holdings.json` lists as a holding whose moves run through oxide's `MultiStepExecutor` and its adapters, with no escrow of its own.

The executor and its adapters are oxide's `multistep` feature project (`vendor/oxide/etherplan/features/multistep`), applied with Etherplan, oxide's deployer, at the commit oxide's `yarn.lock` pins. The deploy builds that Etherplan once into `~/.cache/obsidion-wallet/etherplan/<commit>` (it needs git, npm and the network the first time) and keeps Etherplan's state under `.etherplan/`, per chain. The deployment's `features` lists them as `fea-multistep-<label>`, under oxide's contract ids, with no bridges. The sandbox has none of the contracts the project's Uniswap, WETH, Across and CCTP adapters bind, so it binds the CREATE2 factory in their place: those adapters deploy, and no sandbox route calls them. On a mainnet fork it binds mainnet's, as oxide's mainnet seed (`vendor/oxide/environments/deployments/seeds/v6-prod/features/fea-multistep-v6.json`) names them.

Each vault gets a bridge of its shares, with a Portal from the deployment's factory and the periphery every bridge has, and a feature `fea-vault-<tag>-<label>` (project `position`) that binds Main's bridge as `main`, its own as `position`, and names its `conversion`. A `mock` vault is a `MockVault` over Main's DAI, a stand-in for a MetaMorpho vault (`contracts/src/MockVault.sol`), which the deploy compiles with Foundry. An `address` vault is one already on L1; the deploy skips it where it has no code, and refuses it unless it holds Main's token. `OXIDE_SANDBOX_VAULTS=0` deploys neither the vaults nor the executor; neither does a deploy that adopts shared contracts unless `OXIDE_SANDBOX_VAULTS=1`, nor the E2E world's.

`pnpm sandbox:vault [--vault <tag>] <command>` turns a mock vault's knobs on the running sandbox, as its owner, the deployer (`L1_PRIVATE_KEY`, default anvil account 0). `--vault` defaults to the first mock vault.

| Command | What it does |
| --- | --- |
| `status` | The vault's liquidity, assets, share price and whether it is paused. |
| `liquidity <n\|max>` | What can leave now. A withdrawal past it reverts with `NotEnoughLiquidity()`. |
| `yield <n>` | Mints `n` DAI to the vault, which raises the share price. |
| `fees <in> <out>` | Deposit and redeem fees in basis points. Each comes out of what enters or leaves and goes to the owner; the vault's previews quote it. |
| `pause`, `unpause` | A paused vault takes and pays out nothing (`EnforcedPause()`). |

`pnpm test:native` runs the mock's forge tests.

`holdings.json` also lists Steakhouse Prime USDC (`steakusdc`), a mainnet MetaMorpho vault over USDC with conversion `Psm`: a move in sells DAI to Maker's LitePSM for USDC, and a move out swaps the USDC back to DAI on Uniswap V3. Only a mainnet fork has the vault, so only a fork deploys its bridge and feature. On a fork of block 26335681, 10 DAI moved in landed 9.6215 steakUSDC, worth 9.9999 USDC, and moving those shares out landed 9.9980 DAI, each move in about 27 seconds. The vault accrues every block, so its figures change between reads.

### Moving a vault

The [Holdings CLI](#holdings-cli) moves a vault as it moves Sky: `pnpm holdings in --holding fea-vault-svdai-sandbox --amount 10`, and `out` with the shares. A move's burn pays the executor, the relayer's release runs the route into the vault and deposits the shares (or, moving out, the DAI) into the other bridge's portal, and the account claims that deposit. On a fresh sandbox a move each way settles in about 25 seconds.

A route that reverts does not revert on L1: the relayer simulates the release first, defers it while the simulation reverts, and retries with a backoff that doubles from 30 seconds to 15 minutes. The move waits in `burned` and its burn's record in `finalizing_l1`, with no failure. Once the route can run again, such as after `pnpm sandbox:vault unpause`, the next retry releases it and the move settles. The relayer drops an operation still pending after 14 days. From then on `pnpm holdings recover --id <id>` releases the withdrawal through the executor's `recover` instead: the base token moving in, the vault's shares moving out. The recovery pays the address it is given and is signed by the account's recovery key. Without `--to` the CLI gives the recovery key's own address, the one L1 address the CLI's account has. Before the 14 days, or once the relayer has released it, the recovery is refused.

## Investing assets

A `holdings.json` row with `"kind": "spot"` is an investing asset. The sandbox takes one per token, since the portal factory makes one portal per token: `sasset` on any sandbox, and `weth` and `wbtc` on a fork alone ([Mainnet fork](#mainnet-fork)). `sasset` is `{ "kind": "spot", "conversion": "DaiUsds", "token": "usds", "price": { "mock": "1.00" } }`. The deploy gives it a bridge of Sky's USDS, with the periphery every bridge has, and a `MockV3Aggregator` answering its price in 8 decimals at the current block's timestamp, so it never goes stale. A move converts DAI and USDS 1:1 through Sky's DaiUsds, whatever the feed says, so only the asset's value moves with the price. A deploy without Sky has no USDS and deploys no asset.

With Sky, the deploy passes its DaiUsds to the executor as `skyDaiUsds`. The multistep feature at Oxide's pin deploys the `skyConverterAdapter` only on chain 1, so the sandbox executor has none and the profile generator leaves the asset out with a warning. Oxide `d0f2e956` (#1599) deploys the adapter wherever `skyDaiUsds` is set; the sandbox lists the asset once the pin includes it. `OXIDE_SANDBOX_VAULTS=0` deploys no asset either.

An asset has no manifest feature. The deploy writes its `portals.invest` entry, `invest-<tag>-<label>`, to `sandbox.invest.json` beside the manifest. The profile generator lists those on the pinned deployment whose conversion the executor can run under `portals.invest` and `invest`, with words from `config-service/sandbox-invest-copy.json`. The profile always carries `portals.main`, the fee token's portal alone, and `portals.savings`, one entry per holding it lists. An asset's bridge takes no deposit: it has no `assets` entry, no forwarding-table row and no deposit subsidy the resolver reads.

`pnpm sandbox:vault feed [--tag <tag>] [--usd <n>]` reads a spot asset's price, and with `--usd` sets it. `--tag` defaults to the first spot asset.

## Mainnet fork

`SANDBOX_L1_FORK_URL=<rpc> SANDBOX_L1_FORK_BLOCK=<n> pnpm sandbox:up` starts anvil as a fork of Ethereum mainnet at block `n` and brings the same stack up on it: the Aztec local network, the Oxide stack, the Obsidion contracts and the services. Start from `pnpm sandbox:down --wipe`. The bring-up refuses a fork request while the anvil on 8545 is a plain one or forked another block, and the relayer and resolver keep state per sandbox. Without `SANDBOX_L1_FORK_URL` a bring-up from `--wipe` is the plain one, and a re-run over a live fork completes that fork's stack.

What the fork changes:

- **Fee token.** The DAI bridge's token, and so the fee token, is mainnet DAI (`0x6B175474E89094C44Da98b954EedeAC495271d0F`). The deploy does not create a sandbox DAI.
- **Sky savings.** The sUSDS bridge, the `SkyWithdrawalExecutor` and the `SkyEscrowFactory` bind mainnet USDS (`0xdC035D45d973E3EC169d2276DDab16f1e407384F`), sUSDS (`0xa3931d71877C0E7a3148CB7Eb4463524FEc27fbD`) and the `DaiUsds` converter (`0x3225737a9Bbb6473CB4a45b7244ACa2BeFdB276A`). The deploy creates no Sky mock. The manifest's `fea-sky-sandbox` feature keeps its shape and also lists `variables` that name DAI, USDS and the converter, as oxide's own Sky feature does.
- **Minting.** Mainnet DAI and USDS mint only for a ward. The deploy makes each of the ten anvil dev accounts a ward of both, so every funding path (`oxide:sandbox:fund-sipa`, `sandbox:fund-oxide`, `transfer:anvil` and the deploy's own funding) mints real DAI and USDS with the `mint(address,uint256)` call it makes on a plain sandbox. `pnpm holdings account fund` deposits from a new L1 key of its own, which it makes a ward first.
- **Dev accounts.** On mainnet each anvil dev account delegates (EIP-7702) to a sweeper, so the bring-up clears their code. Their mainnet nonces stay, so contract addresses differ from a plain sandbox's and change with the block.
- **L2 fees.** The bring-up removes Uniswap's `StateView` (`0x7ffe42c4a5deea5b0fec41c94c136cf115597227`) from the fork. With it on the L1 the Aztec sequencer moves the fee asset's price toward mainnet's pool price by 1% a block, and a transaction whose fee was read a block earlier is refused. Without it the L2 fee holds still, as on a plain sandbox.
- **Investing assets.** `holdings.json`'s `weth` and `wbtc` rows deploy a bridge of mainnet WETH and WBTC, bought from USDC on Uniswap V3: `weth` through the 0.05% USDC/WETH pool, `wbtc` through that one and the 0.05% WETH/WBTC pool. The deploy checks each pool with `getPool` on the V3 factory (`0x1F98431c8aD98523631AE4a59f267346ea31F984`), and leaves a row out with its reason when one is missing. Their bridges' plain withdrawal executors charge no fee, since the sandbox's fee is in DAI. A plain sandbox leaves both out: its swap router is a placeholder.
- **Clock.** After forking, the bring-up mines one block at wall-clock time, because the Aztec node refuses an L1 whose newest block is old. sUSDS accrues that gap in one step.

What it needs:

- **An archive-capable mainnet RPC.** The bring-up checks that the endpoint's chain id is 1. Anvil reads accounts and storage from it lazily, so it must serve the pinned block's state for the whole session; most full nodes drop state older than 128 blocks.
- **A pinned block** after Sky launched, for a run that repeats. The deploy refuses a fork that has DAI but lacks USDS, sUSDS or the converter. Without `SANDBOX_L1_FORK_BLOCK` the fork follows the endpoint's head.
- **The URL kept secret** when it carries a key. Pass it in the environment only. The bring-up prints the scheme and host alone, but anvil prints the whole URL to `/tmp/webwallet-sandbox-logs/anvil.log`, carries it on its command line, and answers `anvil_nodeInfo` with it on port 8545, which it opens to the local network. Do not paste the log or the command line, and do not fork with a keyed URL on a network you do not trust.

What it costs:

- **Time.** A bring-up from `--wipe` took 133 s on an 8-core machine against the public `https://eth.drpc.org` at block 26335681, about what a plain one takes. Anvil fetches the block in about 2 s.
- **Memory.** Anvil held 235 MB after the bring-up and 505 MB after a dozen moves, and the whole stack about 5 GB.
- **RPC requests.** Anvil fetches each account and storage slot on first use and keeps a pinned block's state in `~/.foundry/cache/rpc`, which it writes when it stops. That public endpoint's free tier served the bring-up and the moves with no rate-limit error.

What does not work on a fork:

- **DAI's `permit` from a wallet.** The chain id stays 31337, so the profile's `sandbox` network and every service work as on a plain anvil. DAI stored its domain separator at deployment, for chain 1, so it verifies a signature made for chain 1 and refuses one a wallet makes for chain 31337. USDS and sUSDS compute theirs from the chain id and accept a 31337 signature.
- **Minting from another account.** A mint from a browser wallet's own account, which the plain sandbox's DAI allows, reverts.
- **Mainnet's ETH/USD feed.** The deploy etches its price-feed stub over Chainlink's ETH/USD proxy (`0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419`), as on a plain sandbox. `decimals()` and `latestRoundData()` answer with ETH at $1, and the proxy's other calls, such as `latestAnswer()` and `aggregator()`, revert. [Runbook: WETH and WBTC](#runbook-weth-and-wbtc) has what that means for `weth`.
- **Uniswap's `StateView`.** The bring-up removes it (see L2 fees), so a call to that lens reverts.
- **Exact share prices.** sUSDS accrues every second, so a share price read at another block differs from the one a move ran at. `fund-sipa --asset sUSDS --amount 5` delivers about 4.9999999 sUSDS, and `packages/sdk/test/sandbox/skySavings.relayer.test.ts` compares a move's shares with a later `convertToShares`, which a fork does not satisfy.
- **Tests that read the Sky mocks' own interface.** `packages/front-core/test/e2e/sipaRowSweeps.e2e.ts` and `test/holdings/nodeAccount.sandbox.test.ts` find the vault's asset through the mock's `USDS()`, which mainnet sUSDS does not have, and `test/holdings/moves.sandbox.test.ts` breaks the converter through the mock's `owner()`, which mainnet's lacks. So `pnpm test:sandbox` is for a plain sandbox.
- **Other mainnet vaults.** They are on the L1, but the deployment bridges none but the vaults `holdings.json` lists.

### Runbook: a move into Sky and back

From a clean checkout to a completed move. The times and balances are one run's, on an 8-core machine against the public `https://eth.drpc.org` at block 26335681; another block prices the shares differently. It needs Docker, Foundry and the Node version in `.nvmrc`.

1. Build what the sandbox runs. Once per checkout; 121 s the first time and 55 s after.

   ```shell
   pnpm bootstrap
   ```

   It ends with `==> done in 121s`.

2. Start from nothing (9 s). It ends with `>>> sandbox torn down — all ports clear`.

   ```shell
   pnpm sandbox:down --wipe
   ```

3. Bring the sandbox up on the fork (133 s). Keep the block ticker: without it (`--no-ticker`) a move's deposit never becomes claimable.

   ```shell
   export SANDBOX_L1_FORK_URL=<mainnet archive RPC>
   export SANDBOX_L1_FORK_BLOCK=26335681
   pnpm sandbox:up
   ```

   ```
   >>> forking https://eth.drpc.org at block 26335681
   >>> starting anvil
   >>> cleared the dev accounts' mainnet delegations and Uniswap's StateView
   ...
   >>> config profile OK (http://localhost:8083/profiles/sandbox.json)
   ...
   Stack is up. Next:
   ```

4. Make an account (6 s) and fund it with mainnet DAI (8 s). The other commands run from this package too. Each prints a few lines of the sdk's own first, left out below.

   ```shell
   cd packages/tooling/sandbox-env
   pnpm holdings account create
   pnpm holdings account fund --amount 100
   ```

   ```
   account default: 0x25b02d498fa6a12e4d3cd32a5bc25577beb4639d4a0bba51177b1b0e2a60070b
   funded 100 DAI
   ```

5. See the holding the fork serves (7 s): the base and held tokens are mainnet's DAI and sUSDS.

   ```shell
   pnpm holdings list
   ```

   ```
   fea-sky-sandbox: rail skyEscrow, base DAI 0x6B175474E89094C44Da98b954EedeAC495271d0F, held sUSDS 0xa3931d71877C0E7a3148CB7Eb4463524FEc27fbD, moves in open
   ```

6. Move 10 DAI into Sky (37 s). The first two lines are the balances before, the last two the balances after.

   ```shell
   pnpm holdings in --holding fea-sky-sandbox --amount 10
   ```

   ```
   Main: 100 DAI
   fea-sky-sandbox: 0 sUSDS, worth 0 USDS
   quote: lands 8.65408006852523605 sUSDS
     costs 0.3430410570128728 DAI, withdrawal fee 0.1 DAI of it
   move wdraw_mwb0dpiq_u6tsbag8: pending
   move wdraw_mwb0dpiq_u6tsbag8: done
   Main: 90 DAI
   fea-sky-sandbox: 8.654077755489019595 sUSDS, worth 9.656956361904493445 USDS
   ```

7. Read the balance again (6 s). The shares are worth more than a moment ago: the vault accrues with the chain's clock, as it does on mainnet.

   ```shell
   pnpm holdings balance
   ```

   ```
   Main: 90 DAI
   fea-sky-sandbox: 8.654077755489019595 sUSDS, worth 9.65695966249258611 USDS
   ```

8. Move the shares back (27 s). `out` takes its amount in shares, so pass what `balance` shows.

   ```shell
   pnpm holdings out --holding fea-sky-sandbox --amount 8.654077755489019595
   ```

   ```
   Main: 90 DAI
   fea-sky-sandbox: 8.654077755489019595 sUSDS, worth 9.656960484784604799 USDS
   quote: lands 9.4507121203472203 DAI
     costs 0.2062483644373845 DAI, withdrawal fee 0 DAI of it
   move wdraw_mwb0eqet_g60zef2x: pending
   move wdraw_mwb0eqet_g60zef2x: done
   Main: 99.450713764931467729 DAI
   fea-sky-sandbox: 0 sUSDS, worth 0 USDS
   ```

9. List the moves (7 s), then stop the sandbox. A fork's accounts belong to its chain, and `--wipe` removes them.

   ```shell
   pnpm holdings moves
   pnpm sandbox:down --wipe
   ```

   ```
   wdraw_mwb0eqet_g60zef2x: out fea-sky-sandbox, 8.654077755489019595 sUSDS, done, 2026-11-10T18:14:20.213Z
   wdraw_mwb0dpiq_u6tsbag8: in fea-sky-sandbox, 10 DAI, done, 2026-11-10T18:13:32.402Z
   ```

A move that does not end `done` exits 1; `pnpm holdings moves` shows where it stands, and [Holdings CLI](#holdings-cli) has `recover`.

### Runbook: WETH and WBTC

The fork's investing assets, from a bring-up to funded balances and a relayer that checks profit. The prices are one run's, against the public `https://eth.drpc.org` at block 26406100.

1. Bring the sandbox up on the fork, as steps 1 to 3 of the runbook above do. The deploy log, `/tmp/webwallet-sandbox-logs/oxide-deploy.log`, shows each asset's feed frozen before the etch:

   ```
   Froze weth's feed at 196125175597 (8 decimals) into 0x9ce79f1fe40ce81535fb0728bb0594a8894bc361
   Froze wbtc's feed at 6939388000000 (8 decimals) into 0xb0e1884d9d76f8140ec32c635326abe7f698198a
   ```

   A row it leaves out is logged as `Skipping spot asset <tag>: <reason>`, and a row the wallet cannot use as `sandbox profile: leaving out the holding <id>` in `config-profile.log`. The served profile lists `invest-weth-sandbox` and `invest-wbtc-sandbox` under `portals.invest`, each with its path and its frozen feed. `invest-sasset-sandbox` is left out, as [Investing assets](#investing-assets) says.

2. Read the prices. Each asset's feed is a `MockV3Aggregator` the deploy set to its Chainlink feed's answer, and `--usd` sets another.

   ```shell
   cd packages/tooling/sandbox-env
   pnpm sandbox:vault feed --tag weth
   ```

   ```
   invest-weth-sandbox feed 0x9ce79f1fe40ce81535fb0728bb0594a8894bc361
     price  $1961.25175597
   ```

3. Fund the account with each token (11 s each). Nobody here may mint WETH or WBTC, so `--to` writes the depositor's balance into the token's storage on anvil, then deposits it through the asset's bridge.

   ```shell
   pnpm holdings account create
   pnpm holdings account fund --amount 0.5 --to weth
   pnpm holdings account fund --amount 0.01 --to wbtc
   ```

   ```
   funded 0.5 WETH
   funded 0.01 WBTC
   ```

4. Run the relayer with its profit check in place of the one `sandbox:up` started. It runs without `--allow-unprofitable`, so it sends an L1 operation only when its tip pays for the gas; its start-up log shows `"allowUnprofitable":false`. It prices that gas from the $1 ETH/USD stub, which lets almost any tip through, so first set the stub to the frozen WETH price. The wallet's tips read the same stub.

   ```shell
   cast send --rpc-url http://localhost:8545 --private-key <anvil dev key> \
     0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419 "setAnswer(int256)" <WETH's frozen answer, from step 1>
   pkill -f oxide-relayer.js
   pnpm --dir oxide-relayer start:profit
   ```

Two traps:

- **The $1 ETH/USD proxy.** The bring-up etches its $1 stub over Chainlink's ETH/USD proxy, which is `weth`'s feed. The deploy reads the feed before the etch, so no asset is priced from the stub. A deploy run again over the same anvil finds the stub there and leaves `weth` out: `its feed 0x5f4e… is the bring-up's $1 stub`. Start from `pnpm sandbox:down --wipe`. A later deploy over the same anvil, such as `oxide:sandbox:roll-portal`, also sets the stub back to $1.
- **Stale feeds.** A fork's Chainlink feeds stop at the fork block, and the bring-up moves the clock to wall-clock time, so a real feed reads stale at once. The frozen mocks answer at the current block's timestamp and never read stale; their price changes only with `sandbox:vault feed --usd`.

## The Obsidion contracts

`pnpm deploy:contracts [--version <slot>]` runs [`@obsidion/l2-contracts-deployer`](../l2-contracts-deployer/README.md) against the sandbox. The deployer reads its oxide manifest, portal and domain-owner key from env on every network; this command fills them from the files the oxide deploy wrote, with the newest deployment's fee-token bridge as the portal, reads `ADMIN_SECRET_KEY` from this package's `.env` (`sandbox-up` generates it), and has the run write its contracts envelope to the deployer's `.deploy-state/sandbox/manifest-slice.json`, from which `pnpm generate:sandbox` in config-service builds the sandbox profile: an asset for every bridge of that deployment, named by its token's L1 symbol, and the contracts of its features. Other deployer flags pass through.

## Funding

For phone smoke funding, `pnpm oxide:sandbox:fund-sipa --sipa <address> --amount <tokens>` mints the local sandbox DAI (`MintableToken`) to the sandbox token-owner EOA, transfers it to the provided SIPA address, and verifies the amount is above the deposit fee of the manifest forwarding table's deposit row. `--asset sUSDS` funds the sUSDS row instead: it mints the vault's asset (USDS), approves the vault and deposits it for the SIPA, so the SIPA receives the shares, and checks the amount against the sUSDS row's fee. It uses the generated sandbox manifest to find the token and table addresses, so no MetaMask custom network setup is required. `pnpm oxide:sandbox:fund-resolver` tops up the resolver's L2 account, which pays for every `broadcast_sipa`.

## Holdings CLI

`pnpm holdings <command>` moves a sandbox account's funds between Main and the holdings the sandbox serves. Every command but the two `account` ones runs the wallet's moves engine from `@obsidion/front-core/headless`: the `Moves` service starts and recovers a move, and the engine's settle and replay tasks carry it on, so a move here goes through what a move in the wallet goes through.

| Command | What it does |
| --- | --- |
| `account create [--replace]` | Makes the account and saves its keys. `--replace` drops a saved one first. |
| `account fund --amount <n> [--to <tag>]` | Mints Main's L1 token and deposits it to the account. `--to` deposits the token of the bridge with that row key, such as a `holdings.json` tag, instead, dealt on anvil ([Runbook: WETH and WBTC](#runbook-weth-and-wbtc)). |
| `list` | The holdings the account sees: rail, base and held token, and whether moves in are open. |
| `balance [--holding <id>]` | Main's balance, and each holding's shares with what they redeem for in the vault's asset. |
| `in --holding <id> --amount <n> [--no-wait]` | Moves `n` of Main's token into the holding. |
| `out --holding <id> --amount <n> [--no-wait]` | Moves `n` of the holding's shares back to Main. |
| `moves` | Every move the account made, newest first, with where it stands. |
| `recover --id <id> [--to <address>]` | Sends a stalled move's funds back on L1, to `--to` or the account's recovery address. |

Every command takes `--account <alias>` (default `default`). Amounts are in whole tokens, with as many decimals as the token has.

`in` and `out` wait for the move to settle and exit 1 when it ends any other way than done. `--no-wait` returns once the burn is mined; the move then settles during later commands, and `moves` shows where it stands. A Sky move's `recover` is refused with `move.noRecovery` until the move's release is spent on L1 and its burn's record carries the withdrawal id, which the session's withdrawal tracker reads on a pass of its own, every 20 seconds. A vault move's is refused until its burn has waited 14 days, and once its release is spent.

Every command needs the running sandbox (`pnpm sandbox:up` at the repo root): the config service on 8083 for the profile, the Aztec node and anvil. A move also needs the mock enclave, which co-signs its burn, the relayer, which runs its L1 leg, and the block ticker, without which (`--no-ticker`) its deposit never becomes claimable. `CONFIG_PROFILE_URL` names another profile.

An account's keys, PXE store and engine records live under `.holdings/` in this package. They belong to the chain that made them: `pnpm sandbox:down --wipe` removes them, and `sandbox:up` does when it finds the chain gone. Run one command at a time per account. Two at once each load the records file, and the later save wins.

### Example

A move in on a fresh sandbox, after `pnpm holdings account create` and `pnpm holdings account fund --amount 100`:

```
$ pnpm holdings in --holding fea-sky-sandbox --amount 10
Main: 100 DAI
fea-sky-sandbox: 0 sUSDS, worth 0 USDS
quote: lands 9.673560575091666 sUSDS
  costs 0.326439424908334 DAI, withdrawal fee 0.1 DAI of it
move wdraw_mwav641k_rggxl0dt: pending
move wdraw_mwav641k_rggxl0dt: done
Main: 90 DAI
fea-sky-sandbox: 9.673560575091666 sUSDS, worth 9.673560575091666 USDS
```

It took 38 seconds: the burn is proven and mined on L2, the relayer releases it on L1 and runs the escrow, and the account claims the deposit the escrow made. The sdk prints a few lines of its own before the first balance.

### Tests

`pnpm test` covers the CLI with the argument parser's tests, the commands against the engine's fakes, and the file store against the engine's storage contract. `pnpm test:sandbox` needs the running sandbox and is not part of `pnpm test`. CI runs the same two files, each in an in-process E2E world of its own, with no sandbox: `scripts/run_test.sh packages/tooling/sandbox-env <file>` at the repo root, after `make e2e-world`. They run the account against the engine's account contract (`test/holdings/nodeAccount.sandbox.test.ts`), and the commands' own functions through a move in, a move out, a stalled escrow's recovery and a replay on an empty database (`test/holdings/moves.sandbox.test.ts`). Under `pnpm test:sandbox` with the sandbox down, each file fails where it reads the profile, with `no sandbox config at <url>: is it up?`. The recovery case breaks the sandbox's DAI/USDS converter while it runs and mends it after, so run no other Savings move on the sandbox during the suite.

`pnpm test:sandbox:vault` runs the vault's suite (`test/holdings/vaultMoves.sandbox.test.ts`), which `pnpm test:sandbox` also runs: a move in, a move out, a move in and out with deposit and redeem fees set, a move each way recovered after its paused vault outlasts the relayer's wait, the recovery of a move the relayer released first refused, a move out of a vault the profile no longer lists, a replay on an empty database, and an unfinished move into an unlisted vault rebuilt on an empty database and recovered. The session's clock runs ahead to pass the wait; nothing sleeps. CI does not run it: an E2E world deploys no vault, and deploying one would need Etherplan fetched and built and `MockVault` compiled with Foundry in the world's build. It pauses the mock vault and sets its fees while it runs and resets both after, so run no other vault move on the sandbox during the suite.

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

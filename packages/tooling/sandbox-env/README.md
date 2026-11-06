# Sandbox environment

`@obsidion/sandbox-env` stands up the local sandbox around the Obsidion services: it deploys and configures the Oxide L1 stack, runs the Obsidion contract deploy against it, funds sandbox accounts, and writes the generated manifest and `.env.sandbox` files the services boot from. It also holds the local stand-ins for services Oxide hosts in production — `mock-oxide-tee/`, `resolver-service/` and `oxide-relayer/` (each started through its `run.sh`; none is a workspace member). `pnpm sandbox:up` at the repo root drives all of it; the commands below are its steps.

## Quick start

```bash
cd packages/tooling/sandbox-env

# Deploy/configure the local oxide stack (DAI, Sky savings and the holdings), the sandbox manifest and the generated env files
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

The manifest has one schema 5 deployment, label `sandbox`, with a bridge per token: DAI, the fee token that names register in, Sky savings' sUSDS, and each holding's token of `holdings.json`. Every Portal comes from the deployment's one `PortalFactory` and share its `TeeRegistry`, which admits the sandbox PCR0 through the shared `MockNitroValidator`, its L2 Broadcaster, its operation executor and its one mock enclave. Each L2 `OxideToken` is counterfactual: the deploy publishes it for the portal address the factory predicts, then deploys that portal. The fee token's bridge is listed last. `scripts/registerSandboxEnclave.ts` registers a running mock enclave on the `TeeRegistry`, which covers every bridge.

One `ForwardingTable` has a row for each bridge, and every SIPA commits to it. DAI's row lists the deposit, registration and metadata-update intents with no beneficiary fee. sUSDS's row lists the deposit intent with a beneficiary fee of 0.01 sUSDS (`OXIDE_SANDBOX_SKY_BENEFICIARY_FEE`). The table's beneficiary is the stand-in FPC funder, anvil account 1 (`OXIDE_SANDBOX_FEE_BENEFICIARY`), which is also registration fee beneficiary 1. Each row has its own `DepositSubsidy`, and resolver-service watches both tokens.

`OXIDE_SANDBOX_SKY=0` deploys the DAI bridge alone; the holdings come with Sky, whose converter their route executor needs. A deploy that adopts shared contracts (`OXIDE_SANDBOX_ADOPT_SHARED_FROM`) does too, unless `OXIDE_SANDBOX_SKY=1`: Sky makes the DAI mint for its converter, which only the DAI's owner can allow.

## Local migration setup

Complete source signup and funding before deploying the destination. Wait until DAI deposits and Savings deposits settle. For frozen-source tests, freeze every source portal before destination deployment.

Destination deployment updates the shared resolver, registration controller, and resolver operator record. Source signup and registration deposits can fail after those updates.

Set `AZTEC_NODE_URL` to deploy on an existing destination node. Start that node before `pnpm sandbox:up`. Set `PORT_OFFSET=100` to use account service port 5160, resolver port 5170, and enclave port 5171. The config service stays on port 8083.

Set `OXIDE_SANDBOX_ADOPT_SHARED_FROM` to the source manifest path. Set `OXIDE_SANDBOX_NEW_NAME_CORE=1` to keep the source accounts and token but deploy a new name core. This option deploys a new SIPA factory, resolver, NamePortal, and registration controller. The shared registry then uses the new resolver.

For a fresh DAI-only stack, set `SANDBOX_DAI_ONLY=1`. This skips Sky deployment and avoids creating its enclave configuration. It does not remove Sky from an existing stack.

For a v5 source, put the pinned v5 bundle in the destination checkout before you start its wallet. Run `GH_TOKEN=$(gh auth token) pnpm --filter @obsidion/generation-v5 fetch:bundle`. If it exits 2, the release has no bundle for the pinned commit. Then run `aztec-up install 5.2.0` and `pnpm --filter @obsidion/generation-v5 build:bundle`. See [generation-v5](../../generation-v5/README.md).

Start the destination wallet with `REQUIRE_SOURCE_GENERATIONS=true`. The dev server then refuses to start without the pinned bundle. It reads the bundle only at startup, so restart a running server after you fetch or build the bundle. Without the flag, it only warns that the build cannot read Aztec v5 rollups. After login, the import of `generations/v5/index.js` then gets the HTML page and fails with `Failed to fetch dynamically imported module`.

Start the v5 source with `WS_NUM_HISTORIC_CHECKPOINTS=0` to retain its full history. Drive destination blocks before the upgrade. The two nodes share one Anvil instance, and each generation needs its own enclave. Use the same browser origin for both wallet versions. Keep the source manifest available at a separate endpoint when the main config service switches to v6.

## Sky savings

The sUSDS bridge holds Sky's savings shares: USDS, DaiUsds and sUSDS (mocks on a plain sandbox, mainnet's on a fork) and the sUSDS Portal with zk-sUSDS. Like every bridge, it deploys its own `PlainWithdrawalExecutor`, which the manifest names as its `plainWithdrawalExecutor` with that executor's subsidy as its `withdrawalSubsidy`. The `sky` vault row moves into it, so Savings reads it as the yield holding `fea-vault-sky-<label>`. The profile lists the bridge as its sUSDS asset, and the relayer serves both bridges.

The deploy also lays out production's Sky escrow beside it, so the wallet's exit from an older escrow position has one to test against: the `SkyWithdrawalExecutor` that redeems a withdrawal's shares to DAI, and the `SkyEscrowFactory` that moves funds between the DAI and sUSDS Portals, listed as the feature `fea-sky-<label>` (`project` `sky`, bridges `sUsds` and `dai`). The engine lists that position as an exit-only Sky holding on its `skyEscrow` rail only where no holding of its own holds zk-sUSDS, so a manifest without `fea-vault-sky-<label>` shows it, as production's does; `test/holdings/escrow.sandbox.test.ts` opens the session that way ([the Sky escrow rail](../../../docs/bridge/holdings-moves.md#the-sky-escrow-rail)).

## Holdings

`holdings.json` lists the holdings, each `"kind": "yield"` (a vault's shares, which Savings moves) or `"kind": "spot"` (a plain token, which Invest moves). For each entry, the deploy writes `fea-vault-<tag>-<label>` for a yield holding or `fea-token-<tag>-<label>` for a spot one (`project` `position`, bridges `main`, the holding's base, and `position`, the holding's bridge, and `variables.conversion`), and the profile lists the holding under the entry's `kind`, `name` and `riskText`. The base is the DAI bridge, or for a yield holding with `"base": "<tag>"` the bridge of that spot holding, listed before it. A yield holding names `"terms": "erc4626"`, the terms its moves step through, and its share, one of:

- `{ "mock": "<symbol>" }`: a MockVault the deploy makes over its base's token, with a share Portal as bridge `brg-<tag>-<label>`.
- `{ "address": "<vault>" }`: a vault already on L1, with a share Portal as bridge `brg-<tag>-<label>`. On an L1 without it, the deploy skips the entry.
- `{ "bridge": "<key>" }`: a bridge the deployment already has.

A share Portal comes from the deployment's factory, with its own plain executor and subsidies but no forwarding-table row. A `None` yield holding must hold its base's token. The moves route through `fea-multistep-<label>`: the `MultiStepExecutor` and its ERC-4626, portal-deposit and Sky converter adapters. The list holds:

- `svdai`, the Sandbox Vault, a MetaMorpho stand-in: `contracts/src/MockVault.sol`, OpenZeppelin's ERC-4626 over the sandbox DAI, with a liquidity knob (`maxRedeem` and `maxWithdraw` report what can leave now, and a redeem past it reverts with MetaMorpho's `NotEnoughLiquidity()`), a deposit cap (`maxDeposit` is 0 once the vault holds it) and a share price that rises when DAI is sent to it. The package's `build` compiles it with Foundry into `contracts/out`, which the deploy reads, and fails when `forge` is not on `PATH`; `test:native` runs its forge tests.
- `sky`, Sky savings through the route (`DaiUsds`) over the sUSDS bridge, so the profile lists Sky's yield holding as `fea-vault-sky-<label>`. On a plain sandbox the sUSDS is `MockSUsds`, which has no `maxDeposit` or `maxRedeem`; oxide's `ERC4626Adapter` calls only `deposit` and `redeem`.
- On a mainnet fork, real vaults: `gauntlet-dai-core` and `aave-dai` (`None`), and USDC vaults through `Psm` (the LitePSM in, Uniswap v3 out, over the fork's Maker PSM and Uniswap v3 adapters on `fea-multistep-<label>`). Mainnet DAI vaults are thin; the depth is in USDC.

Turn a mock vault's knobs on the running sandbox with (`--vault <tag>` picks one; the first by default):

```shell
pnpm sandbox:vault status            # liquidity, cap, assets and share price
pnpm sandbox:vault liquidity 0       # every exit reverts until released
pnpm sandbox:vault liquidity max     # release
pnpm sandbox:vault cap 0             # a full vault: maxDeposit is 0
pnpm sandbox:vault cap max
pnpm sandbox:vault yield 10          # mint 10 DAI to the vault, raising the share price
```

## Mainnet fork

`SANDBOX_L1_FORK_URL=<rpc> SANDBOX_L1_FORK_BLOCK=<n> pnpm sandbox:up` starts anvil as a fork of Ethereum mainnet at block `n`, so the real tokens and vaults (DAI, USDC, the LitePSM, Morpho and Aave) are on the sandbox's L1. The rest of the bring-up is unchanged: the Aztec local network, the Oxide stack and the services deploy onto the fork. Start from `pnpm sandbox:down --wipe`, because the relayer keeps its state per sandbox.

- **RPC.** It must serve state at the pinned block for the whole session, since anvil reads accounts and slots lazily. A block more than 128 behind the head needs an archive node. `https://eth.drpc.org`'s free tier worked, with no rate-limit errors.
- **Block time.** After forking, the bring-up mines one block at wall-clock time, because the Aztec node refuses an L1 whose newest block is old. A pinned block of any age works.
- **Cost.** A fresh bring-up took 173 s, about as long as a plain one. Anvil used 214 MB, and the whole stack about 6 GB.
- **Chain id.** It stays 31337, so the profile's `sandbox` network and every service work as they do on a plain anvil. Signatures over a mainnet token's cached chain-1 domain separator do not verify.
- **Dev accounts.** On mainnet each anvil dev account delegates (EIP-7702) to a sweeper, and the bring-up clears that code. Their mainnet nonces stay, so the contract addresses differ from a plain sandbox's.
- **Price feed.** The bring-up etches its ETH/USD stub, which answers $1, over mainnet's Chainlink ETH/USD proxy. A real protocol that reads that proxy sees ETH at $1. A token row's `priceFeed` gets its own stub that holds the feed's answer at the fork block (read before the etch), because the fork's clock resumes at wall time and mainnet's feeds would read as stale.
- **Fee token and Sky.** The fee token is mainnet DAI, and Sky savings is mainnet's: USDS, sUSDS (`0xa3931d71877C0E7a3148CB7Eb4463524FEc27fbD`) and the `DaiUsds` converter (`0x3225737a9Bbb6473CB4a45b7244ACa2BeFdB276A`), which the Sky executors and the `multi_step` converter adapter bind. No Sky mock is deployed. The deploy makes each dev account a DAI and USDS ward, so every funding path mints real DAI and USDS with the same `mint(address,uint256)` as on a plain sandbox. DAI's `permit` does not verify, because its domain separator is chain 1's.
- **Vaults.** The deploy bridges the `address` and spot entries of `holdings.json` that have code on the fork. Gauntlet DAI Core (`gtDAIcore`) takes deposits up to block 26300957 and is full (`maxDeposit` 0) from 26300958 to at least 26343000, so the runbook pins 26300000. Morpho Vaults V2, such as Steakhouse Prime USDC, answer 0 to every `max*` read, so the route simulation decides whether a vault takes a move.

### Runbook: DAI into a real vault and back

From a clean checkout, with an archive RPC for mainnet that serves block 26300000 (Alchemy's worked):

```shell
git checkout positions/fork-playground
pnpm bootstrap                                   # 91 s with a warm ~/.cache/obsidion-wallet; a cold one compiles the contracts first
pnpm sandbox:down --wipe                         # 10 s
SANDBOX_L1_FORK_URL=<your mainnet archive RPC> SANDBOX_L1_FORK_BLOCK=26300000 pnpm sandbox:up   # 160 s; ends with the endpoint summary
cd packages/tooling/sandbox-env
pnpm holdings list                               # 5 s; gauntlet-dai-core and sky are `ready`
pnpm holdings account create                     # 5 s; prints the account address
pnpm holdings account fund --amount 100          # 8 s; DAI 100
pnpm savings add --to gauntlet-dai-core --amount 20           # 30 s; prints the move, phase `claimed`, then DAI 80 and the shares
pnpm savings withdraw --from gauntlet-dai-core --amount all   # 35 s; DAI back, less two relayer tips
pnpm savings add --to sky --amount 20            # 35 s; route daiToUsds -> erc4626Deposit -> portalDeposit
pnpm savings withdraw --from sky --amount all    # 40 s
pnpm holdings moves                              # every move with its L2 burn, L1 release and phase
pnpm holdings recover --id <move> --to <L1 address>   # an escrow move whose route reverts: its DAI back to the address
```

A round trip of 20 DAI costs about 0.5 DAI in relayer tips. `savings` moves yield holdings and `invest` spot holdings; `holdings` lists every holding and holds the account, SIPA and bridge commands. `balance`, `moves` and `add-bridge` take `--holding <tag>`. `--account <alias>` keeps several accounts; `sandbox:down --wipe` drops them with the chain.

The web wallet runs against the same stack: run the `pnpm dev` lines that `sandbox:up` prints and open http://localhost:5173 (passkeys need `localhost`). To fund it, copy the deposit address from its Deposit screen and run `pnpm oxide:sandbox:fund-sipa --sipa <address> --amount 100`, which mints real DAI. The wallet has no vault-move screens; moves are CLI only.

To add a vault, add one entry to `holdings.json` and restart from `sandbox:down --wipe`; check first that `maxDeposit` at the pinned block is above the amount:

```json
{ "kind": "yield", "tag": "my-vault", "name": "My Vault", "riskText": "Funds in My Vault carry the risk of its curator and markets.", "terms": "erc4626", "conversion": "None", "share": { "address": "0x…" } }
```

`conversion` is `None` for a DAI vault and `DaiUsds` for a USDS vault; a USDC vault needs `Psm`.

### Spot holdings: ETH and WBTC

A `"kind": "spot"` row is a plain token on its own bridge, with no terms step: `token` is the token, `symbol` what it shows as (the token's own symbol when absent), `feed` its Chainlink USD feed, `pair.path` the Uniswap v3 pool hops from USDC (`<fee>` or `<fee>:<token>:<fee>`), and `pair.direct` any direct pools to other spot holdings' tokens (`<token>:<fee>(,<token>:<fee>)*`); the feature names them `priceFeed`, `path` and `pairs`. Its feature is `fea-token-<tag>-<label>`. A move in buys USDC from the LitePSM and swaps it along `path`; a move out swaps back to DAI. Each swap's `minOut` is the feed's price less 2%. WBTC is the same shape as ETH with other values:

```json
{ "kind": "spot", "tag": "eth", "name": "ETH", "symbol": "ETH", "riskText": "…", "conversion": "UniswapV3", "token": "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2", "feed": "0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419", "pair": { "path": "500" } }
{ "kind": "spot", "tag": "wbtc", "name": "Bitcoin", "riskText": "…", "conversion": "UniswapV3", "token": "0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599", "feed": "0xF4030086522a5bEEa4988F8cA5B36dbC97BeE88c", "pair": { "path": "3000", "direct": "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2:500" } }
```

The wrapped native token also moves as native ETH at its edges, through the `multi_step` feature's WETH adapter:

```shell
pnpm holdings account fund --to eth --amount 0.01                    # wraps a dev account's ETH and deposits it into the WETH portal
pnpm invest withdraw --from eth --amount all --to-l1 <L1 address>    # unwrapWeth on the executor: the address receives ETH, less the relayer tip
pnpm invest add --to wbtc --amount 20                                # 20 DAI into WBTC: psmBuyGem -> uniswapV3ExactIn -> portalDeposit
pnpm invest withdraw --from wbtc --amount all
```

A spot holding also pays out to someone else on L1, swapped into another spot holding's token along a `pair.direct` pool (else through USDC on both paths), unwrapped, or as it is. `--to-user` takes a tag, resolved through the CCIP resolver, or a SIPA address; a SIPA sweeps a token into its bridge only once the forwarding table has the token's row. The deploy adds a Deposit row for each spot holding of `holdings.json`, into its own bridge's portal, tipping the fee token's deposit tip in value at the row's feed; `sipa-rows` adds them to a running fork. The fee token's rows and the vault rows are unchanged: vault shares arrive by the executor, never a SIPA. A SIPA gets WETH, never native ETH: `SIPABase.sweep` and the table's rows are ERC-20 only, and native ETH at a SIPA leaves only through `recoverETH`. So `--to-user` and `sipa-send` deliver WETH (a spot holding's route ends in WETH, with no unwrap), and a manual test sends WETH to the SIPA, not `cast send --value`.

```shell
pnpm invest send --from eth --amount 0.01 --to-l1 <L1 address>                # native ETH
pnpm invest send --from eth --amount 0.01 --as wbtc --to-l1 <L1 address>      # swapped: WBTC
pnpm invest send --from eth --amount 0.01 --to-user <tag>                     # WETH to their SIPA, swept into the eth bridge
pnpm invest send --from eth --amount 0.01 --as wbtc --to-user <tag>           # swapped: WBTC to their SIPA
pnpm invest send --from wbtc --amount 0.0005 --to-user <tag>
pnpm holdings sipa-send --to <tag> --asset eth --amount 0.01                  # from anvil #2: its ETH wrapped, then WETH to their SIPA
pnpm holdings sipa-send --to <tag> --asset wbtc --amount 0.0005               # from anvil #2: WBTC taken from a fork holder, then to their SIPA
pnpm holdings account fund --to-sipa <tag> --amount 100                       # sandbox DAI to their SIPA
pnpm holdings sipa-rows                                                       # the token rows a running fork's table lacks
```

Each prints what the recipient sees: the bridge the sweep credits, or "stray funds on this pin" and why. `sipa-send` and `send --to-user` then wait (`--wait`, default 300 s) for the relayer's sweep and print its tx and the portal deposit, or "no sweep after N s: is the sandbox relayer running?". `--asset` is a spot holding's `holdings.json` tag. The recipient's wallet reads the table's rows when it loads, so a row added to a running fork shows after a reload.

The relayer tip of a move out is in the token, priced at its feed. Oxide's relayer values any token without `asset()` at one USD, so only a relayer that relays at a loss, as the sandbox's does, takes it.

## The Obsidion contracts

`pnpm deploy:contracts [--version <slot>]` runs [`@obsidion/l2-contracts-deployer`](../l2-contracts-deployer/README.md) against the sandbox. The deployer reads its oxide manifest, portal and domain-owner key from env on every network; this command fills them from the files the oxide deploy wrote, with the newest deployment's fee-token bridge as the portal, reads `ADMIN_SECRET_KEY` from this package's `.env` (`sandbox-up` generates it), and has the run write its contracts envelope to the deployer's `.deploy-state/sandbox/manifest-slice.json`, from which `pnpm generate:sandbox --holdings holdings.json` in config-service builds the sandbox profile: an asset for every bridge of that deployment, named by its token's L1 symbol, the contracts of its features, and its holdings. Other deployer flags pass through.

## Funding

For phone smoke funding, `pnpm oxide:sandbox:fund-sipa --sipa <address> --amount <tokens>` mints the local sandbox DAI (`MintableToken`) to the sandbox token-owner EOA, transfers it to the provided SIPA address, and verifies the amount is above the deposit fee of the manifest forwarding table's deposit row. `--asset sUSDS` funds the sUSDS row instead: it mints USDS, approves the vault and deposits it for the SIPA, so the SIPA receives the shares, and checks the amount against the sUSDS row's fee. It uses the generated sandbox manifest to find the token and table addresses, so no MetaMask custom network setup is required. `pnpm oxide:sandbox:fund-resolver` tops up the resolver's L2 account, which pays for every `broadcast_sipa`.

## Portal roll (`pnpm oxide:sandbox:roll-portal`)

Deploys a second oxide portal stack on the **running** sandbox (same ERC20 / registry), a DAI bridge alone, and appends it to `deployments[]` under its own label (`sandbox-<n>`). Sky savings stays on A's deployment. The roll writes `sandbox.historic.json` holding portal A alone for a second relayer that still finalizes withdrawals there, and moves the sandbox pin (`OXIDE_PORTAL` in `oxide-relayer/.env.sandbox`) to B. Fund private notes on A **before** rolling — `fund-sipa` / `fund-asserted` read the pinned tuple and would hit B afterwards. Do not re-run `oxide:sandbox:deploy` or restart `mock-oxide-tee`.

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

`oxide:sandbox:deploy` imports the generated `@oxide/noir-contracts.js` from `vendor/oxide/yarn-project/noir-contracts.js/dest/`. `pnpm build:tooling` does not build it. Step 3 of `packages/tooling/sandbox-env/scripts/dev-env/sandbox-up.sh` compiles Oxide's test contracts with the pinned toolchain, copies the token and Broadcaster artifacts from `pnpm build-contracts`, and generates the bindings. Run `pnpm sandbox:up` once for each checkout and Oxide pin, or run that step by hand. Without it, the deploy fails with `ERR_MODULE_NOT_FOUND` for `Broadcaster.js`.

Because idempotency is against the chain, a restarted sandbox is handled on the next `deploy:contracts`: the recorded addresses no longer exist, so the whole graph deploys fresh.

## L1 block timestamp interval

The node's L1 deploy gives anvil a block timestamp interval of one Ethereum slot, and under automine every L1 transaction is its own block. A burst of L1 transactions while the sequencer is proposing then moves L1 time out of the slot it built for: the Rollup rejects the propose (`Publishing checkpoint at slot N failed with no error message`), the node rolls the proposed block back, and a PXE anchored on it fails with `Reference block … not found`. `pnpm sandbox:up` and the CI sandbox jobs (`.github/scripts/wait-for-sandbox.sh`) remove the interval once the node answers, and `scripts/destinationRollup.sh` removes it again after rollup 2's deploy, so L1 time follows the wall clock between the sequencer's own slot warps. The removal goes once the Aztec pin moves to a release that stops setting the interval under the local network.

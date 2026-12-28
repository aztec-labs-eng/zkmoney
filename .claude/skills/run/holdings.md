# Savings and holdings on the sandbox

Run the `pnpm holdings` and `pnpm sandbox:vault` commands from `packages/tooling/sandbox-env`, with the stack up.

## Sky savings

The sUSDS bridge has mock USDS, DaiUsds and sUSDS on L1, and an sUSDS Portal with zk-sUSDS. The deployment's `MultiStepExecutor` moves funds between it and the DAI bridge, through the `erc4626Adapter`, `portalDepositAdapter` and `skyConverterAdapter` that the manifest's `fea-multistep-<label>` feature lists. No feature names the bridge as a holding: the profile does, as the savings portal `fea-sky-<label>` over the DAI portal with conversion `DaiUsds`, and lists that id in its `holdings`. The profile also lists the bridge as its sUSDS asset, and aztec-relay's relayer releases both bridges' withdrawals.

## Vault holdings

Beside Sky, a deploy on the old path adds each vault `holdings.json` lists as a holding, whose moves run through the same executor. A deploy on the roots adds none and refuses `OXIDE_SANDBOX_VAULTS=1`: oxide#1678 moved the `multistep` feature into zk.money's root (`packages/tooling/l1-deployer/etherplan/modules/features/multistep`), and `run_local_root` deploys no feature yet. At the current Oxide pin `vendor/oxide` has no `etherplan/features`, so an old-path deploy with vaults stops at the step below.

The executor and its adapters are oxide's `multistep` feature project (`vendor/oxide/etherplan/features/multistep`), applied with Etherplan, oxide's deployer, at the commit oxide's `yarn.lock` pins. The deploy builds that Etherplan once into `~/.cache/obsidion-wallet/etherplan/<commit>` (it needs git, npm and the network the first time) and keeps Etherplan's state under `.etherplan/`, per chain. The deployment's `features` lists them as `fea-multistep-<label>`, under oxide's contract ids, with no bridges. The sandbox has none of the contracts the project's Uniswap, WETH, Across and CCTP adapters bind, so it binds the CREATE2 factory in their place: those adapters deploy, and no sandbox route calls them. The Sky converter adapter binds the sandbox's mock `DaiUsds`. On a mainnet fork it binds mainnet's, as oxide's mainnet seed (`vendor/oxide/environments/deployments/seeds/v6-prod/features/fea-multistep-v6.json`) names them, and deploys the Sky converter adapter over mainnet's `DaiUsds`. The E2E world's L1 holds mainnet's contracts too, etched from the forge fork suites' recorded state, and its old-path deploy with no vaults deploys the same contracts one by one, with no Etherplan.

Each vault gets a bridge of its shares, with a Portal from the deployment's factory and the periphery every bridge has, and a feature `fea-vault-<tag>-<label>` (project `position`) that binds Main's bridge as `main`, its own as `position`, and names its `conversion`. A `mock` vault is a `MockVault` over Main's DAI, a stand-in for a MetaMorpho vault (`contracts/src/MockVault.sol`), which the deploy compiles with Foundry. An `address` vault is one already on L1; the deploy skips it where it has no code, and refuses it unless it holds Main's token. `OXIDE_SANDBOX_VAULTS=0` deploys no vault; neither does a deploy that adopts shared contracts unless `OXIDE_SANDBOX_VAULTS=1`, nor the E2E world's. Without a vault the executor is deployed with no Etherplan.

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

The [Holdings CLI](#holdings-cli) moves a vault as it moves Sky: `pnpm holdings in --holding fea-vault-svdai-sandbox --amount 10`, and `out` with the shares. A move's burn pays the executor and requests its release from aztec-relay in the same tx. The relayer's release runs the route into the vault and deposits the shares (or, moving out, the DAI) into the other bridge's portal, and the account claims that deposit. On a fresh sandbox a move each way settles in about 25 seconds.

A route that reverts does not revert on L1: the relayer estimates the release's gas before it sends, and a release whose route reverts fails the estimate. The relayer sends nothing and retries with a backoff that doubles from 1 second to 15 minutes and starts over each time the proven tip moves. The move waits in `burned` and its burn's record in `finalizing_l1`, with no failure. Once the route can run again, such as after `pnpm sandbox:vault unpause`, the next retry releases it and the move settles. The relayer drops the request at its deadline, 23 hours 50 minutes of chain time after the burn was built, and the CLI requests no other. `pnpm holdings recover --id <id>` releases the withdrawal through the executor's `recover` instead: the base token moving in, the vault's shares moving out. The recovery pays the address it is given and is signed by the account's recovery key. Without `--to` the CLI gives the recovery key's own address, the one L1 address the CLI's account has. The recovery is refused until the burn has been proven for an hour with no release, and once the relayer has released it.

## Holdings CLI

`pnpm holdings <command>` moves a sandbox account's funds between Main and the holdings the sandbox serves. Every command but the `account` ones runs the wallet's moves engine from `@obsidion/front-core/headless`: the `Moves` service starts and recovers a move, and the engine's settle and replay tasks carry it on, so a move here goes through what a move in the wallet goes through.

| Command | What it does |
| --- | --- |
| `account create [--replace]` | Makes the account and saves its keys. `--replace` drops a saved one first. |
| `account fund --amount <n> [--bridge <row>]` | Mints Main's L1 token and deposits it to the account. `--bridge weth` wraps ETH and deposits it over the WETH bridge instead. |
| `account balance [--bridge <row>]` | The account's private balance on Main's bridge, or on the row's. |
| `list` | The holdings the account sees: base and held token, and whether moves in are open. |
| `balance [--holding <id>]` | Main's balance, and each holding's shares with what they redeem for in the vault's asset. |
| `in --holding <id> --amount <n> [--no-wait]` | Moves `n` of Main's token into the holding. |
| `out --holding <id> --amount <n> [--no-wait]` | Moves `n` of the holding's shares back to Main. |
| `moves` | Every move the account made, newest first, with where it stands. |
| `recover --id <id> [--to <address>]` | Sends a stalled move's funds back on L1, to `--to` or the account's recovery address. |

Every command takes `--account <alias>` (default `default`). Amounts are in whole tokens, with as many decimals as the token has.

`in` and `out` wait for the move to settle and exit 1 when it ends any other way than done. `--no-wait` returns once the burn is mined; the move then settles during later commands, and `moves` shows where it stands. A move's `recover` is refused until its burn has been proven for an hour with no release, and once its release is spent.

Every command needs the running sandbox (`pnpm sandbox:up` at the repo root): the config service on 8083 for the profile, the Aztec node and anvil. A move also needs the mock enclave, which co-signs its burn and signs its release, aztec-relay's relayer, which runs its L1 leg, and the block ticker, without which (`--no-ticker`) its deposit never becomes claimable. `CONFIG_PROFILE_URL` names another profile.

A burn is a sponsored exit, as the wallet's is: a ClaimFPC pays its fee and requests its release from aztec-relay in the burn's tx. The CLI has a ClaimFPC of its own, a test one whose one rail sponsors any call. The first `account create` deploys it, bridges it fee juice and deposits its relay balance, 100,000 AZTEC, in the `RelayVault`. Each later `account create`, and each command's first burn, deploys another when the node holds none with that rail, and deposits again when the balance is below 20,000 AZTEC. An account subscribes in its first burn. Each burn then takes its tx's max fee and its release's max cost out of the account's allowance on the rail, 20,000 AZTEC a day. The account's other txs pay through the sandbox's SponsoredFPC. The CLI requests a release once. The wallet requests again a release that is late or whose request expired, and the CLI does not.

An account's keys, PXE store and engine records live under `.holdings/` in this package, beside `claim-fpc.json`, which names the CLI's ClaimFPC. They belong to the chain that made them: `pnpm sandbox:down --wipe` removes them, and `sandbox:up` does when it finds the chain gone. Run one command at a time per account. Two at once each load the records file, and the later save wins.

### Example

A move in on a fresh sandbox, after `pnpm holdings account create` and `pnpm holdings account fund --amount 100`:

```
$ pnpm holdings in --holding fea-sky-sandbox --amount 10
Main: 100 DAI
fea-sky-sandbox: 0 sUSDS, worth 0 USDS
quote: lands 9.87 sUSDS
  costs 0.13 DAI
move wdraw_my0zwfp7_1qavc7ni: pending
move wdraw_my0zwfp7_1qavc7ni: done
Main: 90 DAI
fea-sky-sandbox: 9.87 sUSDS, worth 9.87 USDS
```

It took 30 seconds: the burn is proven and mined on L2, the relayer releases it on L1, which runs the move on the executor, and the account claims the deposit the executor made. The sdk and the runtime print a few lines of their own, left out here.

### Tests

`pnpm test` covers the CLI with the argument parser's tests, the commands against the engine's fakes, and the file store against the engine's storage contract. `pnpm test:sandbox` needs the running sandbox and is not part of `pnpm test`. CI runs the same two files, each in an in-process E2E world of its own, with no sandbox: `scripts/run_test.sh packages/tooling/sandbox-env <file>` at the repo root, after `make e2e-world`. They run the account against the engine's account contract (`test/holdings/nodeAccount.sandbox.test.ts`), and the commands' own functions through a move in, a move out, a replay on an empty database, and a move in after the state dir's ClaimFPC is gone from the node or of another rail (`test/holdings/moves.sandbox.test.ts`). Under `pnpm test:sandbox` with the sandbox down, each file fails where it reads the profile, with `no sandbox config at <url>: is it up?`.

`pnpm test:sandbox:vault` runs the vault's suite (`test/holdings/vaultMoves.sandbox.test.ts`), which `pnpm test:sandbox` also runs: a move in, a move out, a move in and out with deposit and redeem fees set, a move each way recovered after its paused vault outlasts the relayer's wait, the recovery of a move the relayer released first refused, a move out of a vault the profile no longer lists, a replay on an empty database, and an unfinished move into an unlisted vault rebuilt on an empty database and recovered. The session's clock runs ahead to pass the wait; nothing sleeps. CI does not run it: an E2E world deploys no vault, and deploying one would need Etherplan fetched and built and `MockVault` compiled with Foundry in the world's build. It pauses the mock vault and sets its fees while it runs and resets both after, so run no other vault move on the sandbox during the suite.

## Mainnet fork

`SANDBOX_L1_FORK_URL=<rpc> SANDBOX_L1_FORK_BLOCK=<n> pnpm sandbox:up` starts anvil as a fork of Ethereum mainnet at block `n` and brings the same stack up on it: the Aztec local network, the Oxide stack, the Obsidion contracts and the services. Start from `pnpm sandbox:down --wipe`. The bring-up refuses a fork request while the anvil on 8545 is a plain one or forked another block, and the relayer and resolver keep state per sandbox. Without `SANDBOX_L1_FORK_URL` a bring-up from `--wipe` is the plain one, and a re-run over a live fork completes that fork's stack.

What the fork changes:

- **Fee token.** The DAI bridge's token, and so the fee token, is mainnet DAI (`0x6B175474E89094C44Da98b954EedeAC495271d0F`). The deploy does not create a sandbox DAI.
- **Sky savings.** The sUSDS bridge and the executor's Sky converter adapter bind mainnet USDS (`0xdC035D45d973E3EC169d2276DDab16f1e407384F`), sUSDS (`0xa3931d71877C0E7a3148CB7Eb4463524FEc27fbD`) and the `DaiUsds` converter (`0x3225737a9Bbb6473CB4a45b7244ACa2BeFdB276A`). The deploy creates no Sky mock.
- **Minting.** Mainnet DAI and USDS mint only for a ward. The deploy makes each of the ten anvil dev accounts a ward of both, so every funding path (`oxide:sandbox:fund-sipa`, `sandbox:fund-oxide`, `transfer:anvil` and the deploy's own funding) mints real DAI and USDS with the `mint(address,uint256)` call it makes on a plain sandbox. `pnpm holdings account fund` deposits from a new L1 key of its own, which it makes a ward first.
- **Dev accounts.** On mainnet each anvil dev account delegates (EIP-7702) to a sweeper, so the bring-up clears their code. Their mainnet nonces stay, so contract addresses differ from a plain sandbox's and change with the block.
- **L2 fees.** The bring-up removes Uniswap's `StateView` (`0x7ffe42c4a5deea5b0fec41c94c136cf115597227`) from the fork. With it on the L1 the Aztec sequencer moves the fee asset's price toward mainnet's pool price by 1% a block, and a transaction whose fee was read a block earlier is refused. Without it the L2 fee holds still, as on a plain sandbox.
- **Clock.** After forking, the bring-up mines one block at wall-clock time, because the Aztec node refuses an L1 whose newest block is old. sUSDS accrues that gap in one step.

What it needs:

- **An archive-capable mainnet RPC.** The bring-up checks that the endpoint's chain id is 1. Anvil reads accounts and storage from it lazily, so it must serve the pinned block's state for the whole session; most full nodes drop state older than 128 blocks. It must also serve `eth_getLogs` over 7,200 blocks: for each request it has not run yet, the relayer reads the last day's logs. Most keyless endpoints allow 50 to 1,500 blocks, and then every relay fails with `Relay request <id> cannot run now: InvalidParamsRpcError`. And it must serve `eth_feeHistory` for the day before the fork block, from which the wallet and the relayer price each relay.
- **A pinned block** after Sky launched, for a run that repeats. The deploy refuses a fork that has DAI but lacks USDS, sUSDS or the converter. Without `SANDBOX_L1_FORK_BLOCK` the fork follows the endpoint's head.
- **The URL kept secret** when it carries a key. Pass it in the environment only. The bring-up prints the scheme and host alone, but anvil prints the whole URL to `/tmp/webwallet-sandbox-logs/anvil.log`, carries it on its command line, and answers `anvil_nodeInfo` with it on port 8545, which it opens to the local network. Do not paste the log or the command line, and do not fork with a keyed URL on a network you do not trust.

What it costs:

- **Time.** A bring-up from `--wipe` took 420 s on a busy machine against a keyed endpoint at block 26335681. A plain one took 291 s there.
- **Memory.** Anvil held 235 MB after the bring-up and 505 MB after a dozen moves, and the whole stack about 5 GB.
- **RPC requests.** Anvil fetches each account and storage slot on first use and keeps a pinned block's state in `~/.foundry/cache/rpc`, which it writes when it stops. A rate-limited endpoint answers some of them with HTTP 429, and anvil tries each up to 20 times.

What does not work on a fork:

- **DAI's `permit` from a wallet.** The chain id stays 31337, so the profile's `sandbox` network and every service work as on a plain anvil. DAI stored its domain separator at deployment, for chain 1, so it verifies a signature made for chain 1 and refuses one a wallet makes for chain 31337. USDS and sUSDS compute theirs from the chain id and accept a 31337 signature.
- **Minting from another account.** A mint from a browser wallet's own account, which the plain sandbox's DAI allows, reverts.
- **Mainnet's ETH/USD feed.** The deploy etches its price-feed stub over Chainlink's ETH/USD proxy (`0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419`), as on a plain sandbox. `decimals()` and `latestRoundData()` answer with ETH at $1, and the proxy's other calls, such as `latestAnswer()` and `aggregator()`, revert.
- **Uniswap's `StateView`.** The bring-up removes it (see L2 fees), so a call to that lens reverts.
- **Exact share prices.** sUSDS accrues every second, so a share price read at another block differs from the one a move ran at. `fund-sipa --asset sUSDS --amount 5` delivers about 4.9999999 sUSDS.
- **Other mainnet vaults.** They are on the L1, but the deployment bridges none but the vaults `holdings.json` lists.

### Runbook: a move into Sky and back

From a clean checkout to a completed move. The times and balances are one run's, on a busy machine against a keyed endpoint at block 26335681; another block prices the shares differently. It needs Docker, Foundry and the Node version in `.nvmrc`.

1. Build what the sandbox runs. Once per checkout; 121 s the first time and 55 s after.

   ```shell
   pnpm bootstrap
   ```

   It ends with `==> done in 121s`.

2. Start from nothing (9 s). It ends with `>>> sandbox torn down — all ports clear`.

   ```shell
   pnpm sandbox:down --wipe
   ```

3. Bring the sandbox up on the fork (420 s). `OXIDE_SANDBOX_VAULTS=0` leaves out the [vaults](#vault-holdings), which do not deploy at the current Oxide pin. Keep the block ticker: without it (`--no-ticker`) a move's deposit never becomes claimable.

   ```shell
   export SANDBOX_L1_FORK_URL=<mainnet archive RPC>
   export SANDBOX_L1_FORK_BLOCK=26335681
   export OXIDE_SANDBOX_VAULTS=0
   pnpm sandbox:up
   ```

   ```
   >>> forking https://mainnet.example at block 26335681
   >>> starting anvil
   >>> cleared the dev accounts' mainnet delegations and Uniswap's StateView
   ...
   >>> config profile OK (http://localhost:8083/profiles/sandbox.json)
   ...
   Stack is up. Next (or rerun with --wallet):
   ```

4. Make an account (60 s the first time on a chain, when it also deploys and funds the CLI's ClaimFPC) and fund it with mainnet DAI (25 s). The other commands run from this package too. The lines that the sdk and the engine's runtime print are left out below.

   ```shell
   cd packages/tooling/sandbox-env
   pnpm holdings account create
   pnpm holdings account fund --amount 100
   ```

   ```
   account default: 0x0f909058c80f95da07c158184ea0c06377020f17d6cc5936779641061f9ff73e
   funded 100 DAI
   ```

5. See the holding the fork serves (11 s): the base and held tokens are mainnet's DAI and sUSDS.

   ```shell
   pnpm holdings list
   ```

   ```
   fea-sky-sandbox: base DAI 0x6B175474E89094C44Da98b954EedeAC495271d0F, held sUSDS 0xa3931d71877C0E7a3148CB7Eb4463524FEc27fbD, moves in open
   ```

6. Move 10 DAI into Sky (63 s). The first two lines are the balances before, the last two the balances after.

   ```shell
   pnpm holdings in --holding fea-sky-sandbox --amount 10
   ```

   ```
   Main: 100 DAI
   fea-sky-sandbox: 0 sUSDS, worth 0 USDS
   quote: lands 8.805938681637114538 sUSDS
     costs 0.13 DAI
   move wdraw_my0w4nkp_6skzb18h: pending
   move wdraw_my0w4nkp_6skzb18h: done
   Main: 90 DAI
   fea-sky-sandbox: 8.805936400912454776 sUSDS, worth 9.869997443685085065 USDS
   ```

7. Read the balance again (14 s). The shares are worth more than a moment ago: the vault accrues with the chain's clock, as it does on mainnet.

   ```shell
   pnpm holdings balance
   ```

   ```
   Main: 90 DAI
   fea-sky-sandbox: 8.805936400912454776 sUSDS, worth 9.870001634174265123 USDS
   ```

8. Move the shares back (45 s). `out` takes its amount in shares, so pass what `balance` shows.

   ```shell
   pnpm holdings out --holding fea-sky-sandbox --amount 8.805936400912454776
   ```

   ```
   Main: 90 DAI
   fea-sky-sandbox: 8.805936400912454776 sUSDS, worth 9.87000247460684969 USDS
   quote: lands 9.740002474606849697 DAI
     costs 0.13 DAI
   move wdraw_my0w61ba_rpvbuu4l: pending
   move wdraw_my0w61ba_rpvbuu4l: done
   Main: 99.740004156371049037 DAI
   fea-sky-sandbox: 0 sUSDS, worth 0 USDS
   ```

9. List the moves (10 s), then stop the sandbox. A fork's accounts belong to its chain, and `--wipe` removes them.

   ```shell
   pnpm holdings moves
   pnpm sandbox:down --wipe
   ```

   ```
   wdraw_my0w61ba_rpvbuu4l: out fea-sky-sandbox, 8.805936400912454776 sUSDS, done, 2026-12-24T01:37:18.886Z
   wdraw_my0w4nkp_6skzb18h: in fea-sky-sandbox, 10 DAI, done, 2026-12-24T01:36:14.425Z
   ```

A move that does not end `done` exits 1; `pnpm holdings moves` shows where it stands, and [Holdings CLI](#holdings-cli) has `recover`.

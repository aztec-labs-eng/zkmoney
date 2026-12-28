# The sandbox stack

`@obsidion/sandbox-env` (`packages/tooling/sandbox-env`) stands up the local sandbox: it deploys and configures the Oxide L1 stack, runs the Obsidion contract deploy against it, funds sandbox accounts, and writes the generated manifest and `.env.sandbox` files the services boot from. It also holds the runners of what others host in production: `mock-oxide-tee/` and `resolver-service/` stand in for Oxide's services, and `relayer/` runs aztec-relay's relayer from the vendored build (`vendor/aztec-relay`). Each starts through its `run.sh`, and none is a workspace member. `pnpm sandbox:up` at the repo root drives all of it.

## Prerequisites

| Tool | Why | Check |
| --- | --- | --- |
| Foundry (`anvil`, `cast`) | L1 with the P256 precompile at `0x100`; onboarding reverts `AA23` without it | `anvil --version` |
| Aztec CLI at the repo's pin | the node, `aztec-nargo` and `@aztec-labs/builder` must match | `node -p "require('./packages/tooling/sandbox-env/package.json').dependencies['@aztec-labs/aztec.js']"` |
| Docker | postgres for account-service and zkmoney-api; redis for the resolver's rate limiter, which fails closed | `docker ps` |
| `jq` | reading the manifest and profile | `jq --version` |

## Bring-up and ports

A fresh chain takes about 2½ min on 8 vCPUs after `pnpm bootstrap`. Logs land in `/tmp/webwallet-sandbox-logs/`.

```shell
pnpm sandbox:down --wipe && pnpm sandbox:up
```

`--no-ticker` skips the rollup 1 block ticker; specs that drive their own blocks need it. `sandbox:up` is idempotent: it completes a partly running stack, detects a wiped chain under a surviving `sandbox.json`, and never restarts a healthy anvil or Aztec node. `pnpm sandbox:up --wallet` also starts the dev server in the background, unless something already answers on 5173, and logs to `web-wallet.log` beside the other logs. To start the dev server by hand, run the command below. Without `ACCOUNT_SERVICE_TARGET` the tag claim fails with Bad Gateway. Without the two L1 variables the wallet requests no relay once the chain is longer than 2,048 blocks.

```shell
cd packages/web-wallet
ACCOUNT_SERVICE_TARGET=http://localhost:5060 \
L1_RPC_TARGET=http://localhost:8547 VITE_L1_RPC_URL=http://localhost:8547 \
VITE_CONFIG_PROFILE_URL=http://localhost:8083/profiles/sandbox.json \
VITE_CONFIG_EXPECTED_PROFILE_ID=sandbox pnpm dev
```

| Port | Service | Gates |
| --- | --- | --- |
| 8545 | anvil (P256) | everything L1 |
| 8547 | L1 fee history | relays: the wallet and the relayer reach anvil through this proxy (`fee-history-proxy.mjs`). They price a relay from a day of base fees, and anvil refuses those of any block but its last 2,048 |
| 8080 | Aztec local network (rollup 1) | everything L2 |
| 8083 | config-service | the profile (`/profiles/sandbox.json`) and the oxide manifest (`/oxide/sandbox.json`) |
| 5060 | account-service | onboarding: NameClaim and SignedTerms signer |
| 5070 | resolver-service | SIPA address resolution and the broadcast that makes a deposit sweepable |
| 6379 | resolver redis | the resolver's rate limiter; no redis, no resolves |
| 5071 | mock TEE enclave | TEE-signed sends and withdrawal finalization, for every bridge |
| 5090 | zkmoney-api | analytics ingest |
| 5097 | sanctions fixture | a one-address SDN list for the relayer and resolver (`OFAC_LIST_URL` / `OXIDE_RESOLVER_SDN_URL` override it) |
| — | aztec-relay's relayer | runs the L1 call of each relay request a wallet makes on the RelayLedger: SIPA sweeps, account calls and withdrawals |
| 5173 | wallet dev server | `sandbox:up --wallet`, or by hand |
| 8081 / 8881 | rollup 2 node / admin | [two-rollup cutover](migration.md#cut-over-to-a-second-rollup-with-the-source-frozen) |

The holdings CLI and the e2e specs take L1 from the profile, which names 8545. On a chain longer than 2,048 blocks, about 3.5 hours with the ticker, they fail to price a relay with `requested block range is out of bounds`. Start a fresh chain for them (`pnpm sandbox:down --wipe && pnpm sandbox:up`).

Every long-lived service `sandbox:up` starts runs in a session of its own (`DETACH` in `packages/tooling/sandbox-env/scripts/dev-env/lib.sh`), so the stack outlives the terminal, CI step or agent session that started it. `nohup` alone does not hold: node resets SIGHUP to its default at startup. To check that the wallet is up, use `curl -sf http://localhost:5173/`.

## Check the stack

`sandbox:up` exits non-zero when anything is missing. Re-check at any time:

```shell
for p in 8083/health 5060/health 5070/health 5090/health; do
  printf '%-12s %s\n' "$p" "$(curl -s -m 3 -o /dev/null -w '%{http_code}' http://localhost:$p)"
done
pgrep -f aztec-relay/yarn-project/relayer/dest/main.js >/dev/null && echo "relayer      up" || echo "relayer      DOWN"
```

A dead resolver or relayer never shows in the UI: the deposit is accepted and never arrives. The relayer logs to `servers.log`.

The manifest has one deployment, label `sandbox`, with three bridges in one forwarding table: Sky savings' sUSDS (`brg-susds-sandbox`), WETH (`brg-weth-sandbox`), then DAI (`brg-dai-sandbox`), the fee token. Its `features` entry `fea-multistep-sandbox` names the `MultiStepExecutor` with the adapters Sky's moves run through and its `WethAdapter`. `OXIDE_SANDBOX_SKY=0 OXIDE_SANDBOX_WETH=0 pnpm sandbox:up` deploys DAI alone. Read each row of the table:

```shell
M=packages/backend/config-service/generated/oxide/sandbox.json
jq '.deployments[-1] | {label, forwardingTable, feeToken, bridges: [.bridges[] | {bridgeId, token, portal}], features}' $M
TABLE=$(jq -r '.deployments[-1].forwardingTable' $M)
FACTORY=$(jq -r '.deployments[-1].depositSIPAFactory' $M)
for token in $(jq -r '.deployments[-1].bridges[].token' $M); do
  cast call $TABLE 'rowFor(address,address)(address,address,uint128,uint128)' $token $FACTORY --rpc-url http://127.0.0.1:8545
done
```

Each row prints its bridge's portal, the beneficiary (the deployment's fee jar, `.deployments[-1].fees.jar`), the beneficiary fee and the sweep tip. A deposit pays the beneficiary 0.26 sUSDS (`260000000000000000`), 0.0001 WETH (`100000000000000`) or 0.25 DAI (`250000000000000000`), and no row has a sweep tip: the relayer is paid in AZTEC from the ClaimFPC's relay balance. `pnpm --dir packages/sdk test:paylink-relayer test/sandbox/forwardingTable.relayer.test.ts` reads the same rows on the live sandbox.

## Rebuild after switching branches

`sandbox:up` does not rebuild workspace TypeScript. A stale `dist` shows up as a blank page, a `SyntaxError` in a module you never touched, or vite saying a sourcemap "points to missing source files".

1. Rebuild the closures, then restart the dev server (`pnpm dev --force` if the warnings survive):
   ```shell
   pnpm build:web-deps && pnpm build:tooling
   ```
2. Only if the oxide pin moved or an oxide build was interrupted:
   ```shell
   rm -f vendor/oxide/dist/l1_contracts/.vendor-sha && node packages/oxide-build/scripts/build-oxide-tee.mjs
   ```
3. For frozen-source refunds only: every build extracts Oxide's pinned refund circuits. This command fails when a circuit has no pin, where a plain build stubs it, and the wallet refuses to prove with a stub.
   ```shell
   pnpm --filter @obsidion/oxide-build build:refund-circuits
   ```

If the sdk build fails with `TS2307 Cannot find module '@oxide/refund-proof/...'`, run `pnpm install --frozen-lockfile`.

## Tear down

```shell
pnpm sandbox:down            # keeps chain state; a warm re-up is fast
pnpm sandbox:down --wipe     # also drops the manifest, .env.sandbox files, relayer state, resolver data, postgres volumes and logs
```

Teardown exits non-zero while a sandbox port still has a listener. It polls for `SANDBOX_PORT_RELEASE_TIMEOUT` seconds (default 10) first.

## The Oxide stack

`pnpm oxide:sandbox:deploy` (in `packages/tooling/sandbox-env`) deploys and configures the Oxide-owned contracts. It writes the sandbox manifest to `packages/backend/config-service/generated/oxide/sandbox.json` (which config-service serves), a `.env.sandbox` beside each service that reads one, and the local Oxide `Registry` resolver record mobile uses before account-service registration. If every `OXIDE_SANDBOX_*` output env var is already supplied, the relay contracts', the fee asset's and the FeePool's included, it skips deployment and only writes config for the DAI bridge from those addresses.

The manifest has one schema 5 deployment, label `sandbox`, with three bridges: DAI, the fee token that names register in, Sky savings' sUSDS, and WETH. The deploy runs the two roots a deployed network runs. Oxide's `run_local_bridges --prebuilt` (`vendor/oxide/deployer`) deploys the DAI bridge: the `TeeRegistry`, which admits the sandbox PCR0 through a mock `NitroValidator`, the `PortalFactory` and the refund verifiers, a `MintableToken` DAI, its Portal, and its L2 `OxideToken`, for which it publishes the class `pnpm build-contracts` compiled. Between the roots the deploy puts aztec-relay on the chain: its `RelayExecutor`, `ProofTimestamper`, `RelayVault` and `OxideWithdrawer` on L1 and its `RelayLedger` on L2. It writes them as the relay seed `packages/tooling/l1-deployer/out/sandbox-relay.json`. zk.money's `run_local_root` (`packages/tooling/l1-deployer`) takes that seed and deploys the app on the bridge: the FPC funder, the channel's operation executor, the accounts, the fees (the fee jar, and the FeePool with its FPC funder and its relay funder), the forwarding table and the name core, with the sandbox's registration fee, minimum and domain owner. The deploy builds the manifest from what they write, `vendor/oxide/dist/sandbox-bridges/local-bridges.json` and `packages/tooling/l1-deployer/out/sandbox-root/local-root.json`. The deployment names the relay contracts (`relayLedger`, `relayVault`, `relayExecutor`, `oxideWithdrawer`, `relayFunder`) and its `fees`. It adds what neither root deploys: the ERC-4337 EntryPoint, the `MultiStepExecutor` every withdrawal pays through, the L2 Broadcaster, the SponsoredFPC, and the Sky, WETH and vault bridges, whose Portals come from the bridges' `PortalFactory`. The fee token's bridge is listed last. `scripts/registerSandboxEnclave.ts` registers a running mock enclave on the `TeeRegistry`, which covers every bridge.

The root's `ForwardingTable` lists DAI's row, with the deposit, registration and add-passkey intents: a deposit pays a beneficiary fee of 0.25 DAI, an added passkey 0.35 DAI, and a registration the fee of its terms. The deploy adds sUSDS's row, with the deposit intent and a beneficiary fee of 0.26 sUSDS (the deposit fee and `OXIDE_SANDBOX_SKY_BENEFICIARY_FEE`, 0.01 sUSDS), and WETH's row, with the deposit intent and a beneficiary fee of 0.0001 WETH. No row has a sweep tip. Every SIPA commits to the table. The table's beneficiary is the root's fee jar. Resolver-service watches every row's token.

A portal roll, a deploy that adopts shared contracts, a mainnet fork, and the E2E world (`OXIDE_SANDBOX_OLD_PATH=1`) still take the old path: the sandbox's own stack, deployed contract by contract. The E2E world's L1 is the in-process L1 sim, which the roots' CLIs cannot deploy on yet: `run_local_bridges` forks the L1 with anvil to measure its pins, and `cast codehash` reads `eth_getProof`, which the sim lacks. It has a stand-in fee jar, anvil account 1 (`OXIDE_SANDBOX_FEE_BENEFICIARY`), a FeePool of its own with both funders, and the fees `OXIDE_SANDBOX_DEPOSIT_FEE` and `OXIDE_SANDBOX_REGISTRATION_SWEEP_FEE`. A deploy on the roots refuses those three settings. These deploys move to the roots once Oxide's `run_local_bridges` can take an underlying already on the L1 and adopt an earlier generation's shared contracts.

`OXIDE_SANDBOX_SKY=0` deploys no Sky savings, and `OXIDE_SANDBOX_WETH=0` no WETH bridge; `SANDBOX_DAI_ONLY=1 pnpm sandbox:up` sets both. A deploy that adopts shared contracts (`OXIDE_SANDBOX_ADOPT_SHARED_FROM`) deploys the DAI bridge alone, unless `OXIDE_SANDBOX_SKY=1`: Sky makes the DAI mint for its converter, which only the DAI's owner can allow. The old path has no WETH bridge.

The [sandbox-env README](../../../packages/tooling/sandbox-env/README.md#eth) describes the WETH bridge and how to fund an account with WETH.

## The relayer

`relayer/run.sh` runs aztec-relay's relayer (`vendor/aztec-relay/yarn-project/relayer/dest/main.js`, which `pnpm --filter @obsidion/aztec-relay-build build:relayer` builds) with Oxide withdrawals on. A wallet requests a relay on the `RelayLedger` through a ClaimFPC rail. The relayer runs the request's L1 call through the `RelayExecutor`, which records a receipt, and claims its pay from the `RelayVault`. It runs a withdrawal once the burn's checkpoint is proven and the mock enclave has signed its finalization, so a withdrawal needs the enclave registered.

The oxide deploy writes `relayer/.env.sandbox`: L1 through the proxy on 8547, the ledger, the vault, the `OxideWithdrawer`, the enclave's URL, and an L1 key derived from the ledger's address, which the deploy funds with 100 ETH. The relayer keeps its state in `relayer/state/`, which every oxide deploy drops. It screens each relay against the SDN fixture on 5097 and, at boot, needs an L1 that answers `eth_simulateV1`.

The deploy deposits 100,000 AZTEC in the vault as the ClaimFPC's relay balance, out of which each relay holds its max cost. Nothing refills it: the FeePool is empty on a sandbox, so its funders pull nothing. A fresh chain (`pnpm sandbox:down --wipe && pnpm sandbox:up`) starts with the full balance. Read a request's receipt on L1, where the first word is the relayer that ran it and zero means not yet run:

```shell
EXECUTOR=$(jq -r '.deployments[-1].relayExecutor' packages/backend/config-service/generated/oxide/sandbox.json)
cast call $EXECUTOR 'receipts(bytes32)(address,uint96)' $REQUEST_ID --rpc-url http://127.0.0.1:8545
```

## The Obsidion contracts

`pnpm deploy:contracts [--version <slot>]` runs [`@obsidion/l2-contracts-deployer`](../../../packages/tooling/l2-contracts-deployer/README.md) against the sandbox. The deployer reads its oxide manifest, portal and domain-owner key from env on every network; this command fills them from the files the oxide deploy wrote, with the newest deployment's fee-token bridge as the portal, gives the ClaimFPC the sandbox's NamePortal recipient and migration claim deadline (`CLAIM_FPC_NAME_PORTAL_RECIPIENT` and `CLAIM_FPC_MIGRATION_CLAIM_DEADLINE` override them; both are part of the ClaimFPC's address, so set an override for the oxide deploy too), reads `ADMIN_SECRET_KEY` from the package's `.env` (`sandbox-up` generates it), and has the run write its contracts envelope to the deployer's `.deploy-state/sandbox/manifest-slice.json`, from which `pnpm generate:sandbox` in config-service builds the sandbox profile: an asset for every bridge of that deployment, named by its token's L1 symbol, and the contracts of its features. Other deployer flags pass through.

Because idempotency is against the chain, a restarted sandbox is handled on the next `deploy:contracts`: the recorded addresses no longer exist, so the whole graph deploys fresh. `pnpm sandbox:up` first drops the old chain's envelope. If you redeploy by hand, delete `.deploy-state/sandbox` yourself. Otherwise the profile lists the old chain's ClaimFPC as retired, and the wallet can't request a sweep because that ClaimFPC's contracts are gone.

## From scratch

`pnpm sandbox:up` runs these steps. To run them by hand:

```bash
# Start the chain first
anvil --odyssey --host 0.0.0.0 --port 8545 --chain-id 31337
# L1 for the relayer and the wallet, on 8547
node packages/tooling/sandbox-env/scripts/dev-env/fee-history-proxy.mjs
# No tip bump: with no other senders, Aztec's L1 sender would bump its own last tip until relays wait
export L1_PRIORITY_FEE_BUMP_PERCENTAGE=0
aztec start --local-network --l1-rpc-urls http://127.0.0.1:8545
# Once the node answers
curl -s -X POST http://127.0.0.1:8545 -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","method":"anvil_removeBlockTimestampInterval","params":[],"id":1}'

cd packages/tooling/sandbox-env
pnpm oxide:sandbox:deploy
pnpm deploy:contracts
pnpm oxide:sandbox:fund-sipa --sipa 0xSipaAddress --amount 1000
```

`oxide:sandbox:deploy` imports the generated `@oxide/noir-contracts.js` from `vendor/oxide/yarn-project/noir-contracts.js/dest/`. `pnpm build:tooling` does not build it. Step 3 of `packages/tooling/sandbox-env/scripts/dev-env/sandbox-up.sh` extracts Oxide's pinned test contracts, copies the token and Broadcaster artifacts from `pnpm build-contracts`, and generates the bindings. Run `pnpm sandbox:up` once for each checkout and Oxide pin, or run that step by hand. Without it, the deploy fails with `ERR_MODULE_NOT_FOUND` for `Broadcaster.js`.

## L1 block timestamp interval

The node's L1 deploy gives anvil a block timestamp interval of one Ethereum slot, and under automine every L1 transaction is its own block. A burst of L1 transactions while the sequencer is proposing then moves L1 time out of the slot it built for: the Rollup rejects the propose (`Publishing checkpoint at slot N failed with no error message`), the node rolls the proposed block back, and a PXE anchored on it fails with `Reference block … not found`. `pnpm sandbox:up` and the CI sandbox jobs (`.github/scripts/wait-for-sandbox.sh`) remove the interval once the node answers, and `scripts/destinationRollup.sh` removes it again after rollup 2's deploy, so L1 time follows the wall clock between the sequencer's own slot warps. The removal goes once the Aztec pin moves to a release that stops setting the interval under the local network.

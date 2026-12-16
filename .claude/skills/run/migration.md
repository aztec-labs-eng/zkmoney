# Migration on the sandbox

The wallet refunds its notes and deposits from a frozen portal A and settles them on portal B. Run commands from the repo root. Several steps need a terminal each:

| Terminal | What runs there |
| --- | --- |
| **[A] shell** | One-shot commands. They target rollup 1 (:8080) unless the command sets `AZTEC_NODE_URL`. |
| **[B] wallet** | The wallet dev server, or `sandbox:up --wallet`. Leave it running. |
| **[C] rollup 2** | The second rollup's node (two-rollup cutover only). Leave it running. |
| **[D] rollup 2 blocks** | Block driver for rollup 2 (two-rollup cutover only). Leave it running. |

## Portal roll

`pnpm --filter @obsidion/sandbox-env oxide:sandbox:roll-portal` deploys a second oxide portal stack on the **running** sandbox (same ERC20 and registry), a DAI bridge alone, and appends it to `deployments[]` under its own label (`sandbox-<n>`). Sky savings stays on A's deployment, whose escrow factory is bound to A's DAI Portal. The roll writes `sandbox.historic.json` holding portal A alone for a second relayer that still finalizes withdrawals there, and moves the sandbox pin (`OXIDE_PORTAL` in `oxide-relayer/.env.sandbox`) to B. Fund private notes on A **before** rolling: `fund-sipa` and `fund-asserted` read the pinned tuple and would hit B afterwards. Do not re-run `oxide:sandbox:deploy` or restart `mock-oxide-tee`.

B goes on `AZTEC_NODE_URL`'s rollup. On a second rollup (`scripts/destinationRollup.sh`, :8081), the roll also deploys the Obsidion contracts and a NamePortal there, keeps A's profile version beside B's, and runs each relayer against its own portal's node (`--source-node`, default :8080, for A).

## Migrate from a frozen portal (one rollup)

1. [A] Start a fresh chain (`pnpm sandbox:down --wipe && pnpm sandbox:up`) and extract the refund circuits ([Rebuild after switching branches](stack.md#rebuild-after-switching-branches), step 3).
2. [Onboard and fund](wallet-flows.md#onboard).
3. Browser: **Create payment link** → `20` → **Next** → **Confirm** → **Create paylink**. Wait until the balance shows at least $80. The link's spend turns the funding deposit into notes of change.
4. [A] Leave a deposit on A that nothing spends before the freeze, so it refunds as a frozen deposit:
   ```shell
   pnpm fund:sipa --tag <handle> --amount 10
   ```
5. [A] Retire A, deploy B, point the wallet at B, and mark B as a deployment the upgrade serves:
   ```shell
   OXIDE_SANDBOX_METADATA_MIGRATION=1 pnpm --filter @obsidion/sandbox-env oxide:sandbox:roll-portal
   ```
6. [A] Freeze A once the funds are in a proven block (`--after-tx <L2 tx hash>` waits on one send):
   ```shell
   pnpm --filter @obsidion/sandbox-env oxide:sandbox:freeze-portal
   ```
   A portal freezes only once its rollup is no longer its registry's canonical one, so the script first makes a stand-in rollup canonical there; the nodes keep running their own rollups. A's other bridges (sUSDS) freeze with it, also on a rerun once A is frozen: a live one leaves the wallet unable to check the old funds, and the mock TEE refunds none of theirs. `--unprocessed-after <L1 tx hash>` instead leaves that transaction's portal deposit unprocessed: it freezes before a checkpoint absorbs the deposit, mines L1 past its finality, and prints whether it froze unprocessed. It refuses once a checkpoint has absorbed the deposit. On one rollup, step 5's deploys are L2 activity after any earlier deposit, so the two-rollup cutover is where to leave one unprocessed.
7. [A] Deploy the migration feature for A on B (step 5 of the two-rollup cutover). You can deploy it before or after the freeze: the subsidy pays only after A is frozen. A frozen source moves only through it: until the manifest lists it, the wallet lists A's funds as waiting ("… can upgrade once the new version is ready") and offers no upgrade. The wallet reads the manifest again every 30 s, so no reload is needed once the feature is in.
8. Browser: reload, or wait for the feature to be read → **Upgrade now** → approve each passkey prompt: the tag moved with the roll, so first the record update, then one per refund batch of the account's own funds (two here: the notes, the deposit); the link's refund needs no prompt. Nothing asks for a deposit. If the tag is already current, there is no record update prompt.
9. Browser: reload. There is no migration prompt.

Expect the tag to settle about two minutes after the last approval, and the refunds to reach B about two minutes after that. B receives the notes, the deposit and the open link's escrow in full: the migration subsidy pays the relayer, and a direct deposit pays no fee.

### Verify the payout independently

```shell
RPC=http://127.0.0.1:8545
M=packages/backend/config-service/generated/oxide
A=$(jq -r '.deployments[0].bridges[0].portal' $M/sandbox.historic.json)
FEE_BRIDGE='.deployments[-1] | .feeToken as $fee | .bridges[] | select(.token == $fee)'
B=$(jq -r "$FEE_BRIDGE | .portal" $M/sandbox.json)
DAI=$(jq -r "$FEE_BRIDGE | .token" $M/sandbox.json)
EXECUTOR=$(jq -r '.deployments[-1].features[] | select(.project == "migration") | .contracts.migrationExecutor' $M/sandbox.json)

cast logs --from-block 0 --address $A 'Frozen(uint256 indexed,uint256 indexed,bytes32,uint256)' --rpc-url $RPC
cast logs --from-block 0 --address $A 'Deposit(bytes32 indexed,uint256,bytes32,uint256)' --rpc-url $RPC
cast logs --from-block 0 --address $A 'WithdrawalOrRefund(uint8 indexed,bytes32 indexed,address indexed,uint256)' --rpc-url $RPC
cast logs --from-block 0 --address $B 'Deposit(bytes32 indexed,uint256,bytes32,uint256)' --rpc-url $RPC
cast call $DAI 'balanceOf(address)(uint256)' $A --rpc-url $RPC
```

`WithdrawalOrRefund`'s first topic is the flow (`1` = frozen-notes refund, `2` = frozen-deposit refund, `3` = unprocessed-deposit refund) and its third the recipient. A deposit's third `Deposit` field is its key; feed it to `node_getL1ToL2MessageCheckpoint` (below) to get the checkpoint its message is assigned to, built or not. At or below the freeze checkpoint means a frozen deposit, above it unprocessed:

```shell
curl -s localhost:8080 -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","method":"node_getL1ToL2MessageCheckpoint","params":["<KEY>"],"id":1}'
```

`cast logs` prints raw hex; decode an amount with `cast abi-decode "x()(uint256,bytes32,uint256)" <data>`. Two relations must hold:

- Per refund batch, A's refund goes to `$EXECUTOR`, and B's deposit in the same transaction = A's refund: the migration executor deposits the whole amount under the account's commitment.
- A's DAI balance = everything A ever deposited minus everything A ever refunded (deposits waiting on L1 finality, and whatever no batch affords).

## Cut over to a second rollup with the source frozen

Portal A stays frozen on rollup 1 (:8080); B goes on rollup 2 (:8081). The user signs in on rollup 2 with an account still bound to rollup 1, and the wallet refunds A's notes through rollup 1's node.

1. Steps 1–4 of the one-rollup migration.
2. [A] Leave a second deposit for the freeze to catch unprocessed. Make it before the cutover, which moves the tag to rollup 2. `--skipBlockAdvance` adds no rollup 1 blocks, which would process it:
   ```shell
   pnpm fund:sipa --tag <handle> --amount 10 --skipBlockAdvance
   cast logs --from-block 0 --address <sipa it printed> 'Sweep(uint256,uint256)' --rpc-url http://127.0.0.1:8545
   ```
   The relayer sweeps it within a minute; note the second `Sweep` log's transaction hash.
3. [C] Start rollup 2, its own L1 deployment on the same anvil:
   ```shell
   packages/tooling/sandbox-env/scripts/destinationRollup.sh
   ```
4. [A] Roll onto rollup 2, about 90 s:
   ```shell
   AZTEC_NODE_URL=http://localhost:8081 AZTEC_NODE_ADMIN_URL=http://localhost:8881 \
   OXIDE_SANDBOX_METADATA_MIGRATION=1 pnpm --filter @obsidion/sandbox-env oxide:sandbox:roll-portal
   ```
   B and the Obsidion contracts go on rollup 2, with B's own NamePortal. The profile keeps A's version, two relayers run (historic on :8080, current on :8081), and resolver-service and account-service restart onto rollup 2. It refuses to start while the deployer holds a pending bridge claim from rollup 1.
5. [A] Deploy the migration feature for A on B. It deploys a `MigrationExecutor` from A into B and its `MigrationSubsidy`, funds the subsidy with 1000 DAI, and adds the feature to B's deployment in the served manifest. You can deploy it before or after the freeze (step 6): the subsidy pays only after A is frozen. Run it again to replace the entry; it uses the executor that the manifest lists for A unless you add `--redeploy`:
   ```shell
   A=$(jq -r '.deployments[0] | .feeToken as $fee | .bridges[] | select(.token == $fee) | .portal' \
     packages/backend/config-service/generated/oxide/sandbox.historic.json)
   pnpm --filter @obsidion/sandbox-env oxide:sandbox:migration-feature --source-portal $A
   ```
   This step is required: a frozen source moves only through the executor, with no relayer tip, since the subsidy pays the relayer. Without the feature, the wallet lists A's funds as waiting ("… can upgrade once the new version is ready") and moves none of them; an outdated tag still upgrades on its own. It reads the manifest again every 30 s, so the feature is picked up with no reload. A frozen source never updates the tag: the record update does, with no deposit. The subsidy pays in B's DAI, also for an sUSDS source. For an sUSDS source, add `--destination-portal <B's sUSDS portal>`: the default destination is the pinned DAI portal, and the executor moves funds only between portals of one underlying, so without the flag the script stops with "the executor migrates only between portals of one underlying". `--help` lists the config flags (`--fund`, `--profit`, `--max`, `--min`).
6. [A] Freeze A on rollup 1. It prints that the second deposit froze unprocessed:
   ```shell
   pnpm --filter @obsidion/sandbox-env oxide:sandbox:freeze-portal --unprocessed-after <sweep tx hash>
   ```
7. [D] Drive rollup 2's blocks:
   ```shell
   AZTEC_NODE_URL=http://localhost:8081 pnpm --filter @obsidion/sandbox-env sandbox:drive-blocks
   ```
8. [A] Check the profile: the current version is on :8081, and A's version on :8080.
   ```shell
   curl -s localhost:8083/profiles/sandbox.json | jq '.current, (.versions | map_values(.nodeUrl))'
   ```
9. Browser: reload. The wallet has no session on rollup 2 and opens at `/claim`. **Log in** → type your tag → **Login** (or **Show passkeys**) → approve. Home shows the balance still on A, notes, deposits and the open link, and nothing opens by itself. The banner is **Upgrade to keep using zk.money**, and **Send** opens **Upgrade to send** with its approvals and no fee line: with the tag outdated on this version (the usual case after the cutover), the approvals count the record update too. The Send screen stays closed. **Maybe later**, then press the banner to open the upgrade.
10. Browser: **Upgrade now** → approve each prompt as the dialog counts it (**Approve k of N**): the record update when the tag is outdated, then the notes and each deposit; the link's refund asks none. Nothing asks for a deposit, and the batches pay no relayer tip. A refused prompt stops the run, and **Continue approving (k of N)** asks only for what is left; a reload offers it too. Once the last approval is proven, **Upgrading...** stays up: keep the tab open while it shows **Keep zk.money open**, until every batch is sent. It then shows **Safe to close the app**, checks off **Withdraw from old wallet**, **Deposit to new wallet** and **Update your account** as the funds move, and ends on **Upgrade complete** once they land; **Go to wallet** returns to Home.
11. Browser: reload. There is no migration prompt, and activity lists the upgrade as one row over its batches; each batch shows its amount, its **Status** and the L2 transaction it was **Sent in**, and no relayer tip or deposit address. Once that row is complete and the banner is gone, **Send** opens the Send screen.

Expect steps 3–6 to take under three minutes, the upgrade to settle about 220 s after **Upgrade now**, and the funds to reach rollup 2 about two minutes later.

Manual acceptance, in a real Chrome with a real passkey (the automated run's virtual authenticator needs no focus or user activation):

- **Cancel** the second prompt: **Continue approving (2 of N)** finishes, and no approval is asked twice.
- Close the dialog during the last proof: nothing is published. The Home banner reopens it, and **Continue upgrade** asks for nothing.
- Once every batch is sent, the bell's running row ends and the tab may close; a reload finishes the upgrade on its own.
- Activity shows one Upgrade row listing every batch, the first included, complete once each has arrived.
- Until the upgrade is done, Deposit, Receive, Send, Withdraw, a payment link and a Savings move each open the sheet titled for the action. Right after a reload they hold on the loading screen for a moment while the check runs.

To verify the payout, use [Verify the payout independently](#verify-the-payout-independently) unchanged: A and B's L1 state lives on the one anvil both rollups share.

To stop: Ctrl-C [D] and [C], then [A] `pnpm sandbox:down`, which stops both networks. A later `sandbox:up` writes a one-version profile again.

Automated:

- [A] All of this cutover, operator steps included, in a browser (about 11 min):
  ```shell
  pnpm sandbox:down --wipe && pnpm sandbox:up --no-ticker
  pnpm --filter @obsidion/web-wallet test:e2e:qa:two-rollup
  ```
  `QA_REFUSE_SECOND=1` refuses the second prompt, `QA_RELOAD_PREPARING=1` reloads while approving, and `QA_CLOSE_PREPARING=1` closes the dialog during the last proof; each run checks that no approval is asked twice.
- The SDK-level run is `test:e2e:metadata-settlement` in `packages/front-core`, with `METADATA_SOURCE_NODE_URL` set to rollup 1 and `AZTEC_NODE_URL` / `AZTEC_NODE_ADMIN_URL` to rollup 2. CI runs the same modes on two light nodes on one L1 sim, with no sandbox: `METADATA_TWO_ROLLUP=1 packages/front-core/scripts/run_test.sh test/e2e/metadataSettlement.e2e.ts`.
- `METADATA_V5_SOURCE=1` on the same command migrates from Oxide's v5 release instead. Oxide's v5 source runner starts its own Aztec 5.2.0 rollup on the sandbox's anvil, and the wallet's v5 bundle refunds it in a headless browser. Fetch or build that bundle first ([generation-v5](../../../packages/generation-v5/README.md)). Only `aztec start --local-network` must run.

## Local migration setup

Complete source signup and funding before deploying the destination. Wait until DAI deposits and Savings deposits settle. For frozen-source tests, freeze every source portal before destination deployment.

Destination deployment updates the shared resolver, registration controller, and resolver operator record. Source signup and registration deposits can fail after those updates.

Set `AZTEC_NODE_URL` to deploy on an existing destination node. Start that node before `pnpm sandbox:up`. Set `PORT_OFFSET=100` to use account service port 5160, resolver port 5170, and enclave port 5171. The config service stays on port 8083.

Set `OXIDE_SANDBOX_ADOPT_SHARED_FROM` to the source manifest path. Set `OXIDE_SANDBOX_NEW_NAME_CORE=1` to keep the source accounts and token but deploy a new name core. This option deploys a new SIPA factory, resolver, NamePortal, and registration controller. The shared registry then uses the new resolver. A source manifest from a build before the add-passkey intent needs this option, or a redeploy of the source at the current pin first: its SIPA factory cannot bless the add-passkey implementation.

For a fresh DAI-only stack, set `SANDBOX_DAI_ONLY=1`. This skips Sky and WETH deployment and avoids creating Sky's enclave configuration. It does not remove either from an existing stack.

For a v5 source, put the pinned v5 bundle in the destination checkout before you start its wallet. Run `GH_TOKEN=$(gh auth token) pnpm --filter @obsidion/generation-v5 fetch:bundle`. If it exits 2, the release has no bundle for the pinned commit. Then run `aztec-up install 5.2.0` and `pnpm --filter @obsidion/generation-v5 build:bundle`. See [generation-v5](../../../packages/generation-v5/README.md).

Start the destination wallet with `REQUIRE_SOURCE_GENERATIONS=true`. The dev server then refuses to start without the pinned bundle. It reads the bundle only at startup, so restart a running server after you fetch or build the bundle. Without the flag, it only warns that the build cannot read Aztec v5 rollups. After login, the import of `generations/v5/index.js` then gets the HTML page and fails with `Failed to fetch dynamically imported module`.

Start the v5 source with `WS_NUM_HISTORIC_CHECKPOINTS=0` to retain its full history. Drive destination blocks before the upgrade. The two nodes share one Anvil instance, and each generation needs its own enclave. Use the same browser origin for both wallet versions. Keep the source manifest available at a separate endpoint when the main config service switches to v6.

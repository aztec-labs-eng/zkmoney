---
title: Sandbox End-to-End Runbook
---

# Sandbox end-to-end runbook

Run a wallet feature against the local sandbox: real anvil L1, real Aztec node, real oxide contracts and backend services. Demo mode (`?demo=`) only proves the UI renders.

Each step names the terminal it runs in:

| Terminal | What runs there |
| --- | --- |
| **[A] shell** | Repo root. One-shot commands. They target rollup 1 (:8080) unless the command sets `AZTEC_NODE_URL`. |
| **[B] wallet** | The wallet dev server. Leave it running. |
| **[C] rollup 2** | The second rollup's node (§6c only). Leave it running. |
| **[D] rollup 2 blocks** | Block driver for rollup 2 (§6c only). Leave it running. |
| **Browser** | <http://localhost:5173> |

## 1. Prerequisites

| Tool | Why | Check |
| --- | --- | --- |
| Foundry (`anvil`, `cast`) | L1 with the P256 precompile at `0x100`; onboarding reverts `AA23` without it | `anvil --version` |
| Aztec CLI at the repo's pin | the node, `aztec-nargo` and `@aztec-labs/builder` must match | `node -p "require('./packages/tooling/sandbox-env/package.json').dependencies['@aztec-labs/aztec.js']"` |
| Docker | postgres for account-service and zkmoney-api; redis for the resolver's rate limiter, which fails closed | `docker ps` |
| `jq` | reading the manifest and profile | `jq --version` |

## 2. Bring the stack up

1. [A] Fresh chain (about 2½ min on 8 vCPUs after `pnpm bootstrap`, whether or not `noir-contracts.js` and the relayer and resolver runtimes are already built; logs in `/tmp/webwallet-sandbox-logs/`):
   ```shell
   pnpm sandbox:down --wipe && pnpm sandbox:up
   ```
   `--no-ticker` skips the rollup 1 block ticker; specs that drive their own blocks need it.
2. [B] Start the wallet. `pnpm sandbox:up --wallet` does it for you: after the stack it starts the dev server in the background, unless something already answers on 5173, and logs to `web-wallet.log` beside the other logs. By hand, `ACCOUNT_SERVICE_TARGET` is required: without it the tag claim fails with Bad Gateway.
   ```shell
   cd packages/web-wallet
   ACCOUNT_SERVICE_TARGET=http://localhost:5060 \
   VITE_CONFIG_PROFILE_URL=http://localhost:8083/profiles/sandbox.json \
   VITE_CONFIG_EXPECTED_PROFILE_ID=sandbox pnpm dev
   ```

| Port | Service | Gates |
| --- | --- | --- |
| 8545 | anvil (P256) | everything L1 |
| 8080 | Aztec local network (rollup 1) | everything L2 |
| 8083 | config-service | the profile (`/profiles/sandbox.json`) and the oxide manifest (`/oxide/sandbox.json`) |
| 5060 | account-service | onboarding, gasless tag claim |
| 5070 | resolver-service | SIPA address resolution and the broadcast that makes a deposit sweepable |
| 6379 | resolver redis | the resolver's rate limiter; no redis, no resolves |
| 5071 | mock TEE enclave | TEE-signed sends and withdrawal finalization, for every bridge |
| 5090 | zkmoney-api | analytics ingest |
| 5097 | sanctions fixture | a one-address SDN list for the relayer and resolver (`OXIDE_RELAYER_SDN_URL` / `OXIDE_RESOLVER_SDN_URL` override it) |
| — | oxide-relayer | executes L1 operations broadcast on L2: SIPA sweeps, withdrawal releases, swap-escrow deploys |
| 5173 | wallet dev server | [B], or `sandbox:up --wallet` |
| 8081 / 8881 | rollup 2 node / admin (§6c) | [C] |

## 2b. Rebuild after switching branches

`sandbox:up` does not rebuild workspace TypeScript. A stale `dist` shows up as a blank page, a `SyntaxError` in a module you never touched, or vite saying a sourcemap "points to missing source files".

1. [A] Rebuild the closures, then restart [B] (`pnpm dev --force` if the warnings survive):
   ```shell
   pnpm build:web-deps && pnpm build:tooling
   ```
2. [A] Only if the oxide pin moved or an oxide build was interrupted:
   ```shell
   rm -f vendor/oxide/dist/l1_contracts/.vendor-sha && node packages/oxide-build/scripts/build-oxide-tee.mjs
   ```
3. [A] Frozen-source refunds only (§6b, §6c): every build extracts Oxide's pinned refund circuits. This command fails when a circuit has no pin, where a plain build stubs it, and the wallet refuses to prove with a stub.
   ```shell
   pnpm --filter @obsidion/oxide-build build:refund-circuits
   ```

If the sdk build fails with `TS2307 Cannot find module '@oxide/refund-proof/...'`, run `pnpm install --frozen-lockfile`.

## 2c. Serve the wallet at a public URL

A browser on another machine cannot reach the stack's `localhost` ports. Put the dev server behind any https tunnel or reverse proxy (ngrok, a Codespaces or Capy published port, Tailscale Serve, a proxy of your own) and name its origin in `SANDBOX_PUBLIC_ORIGIN`. Only port 5173 has to be reachable.

1. Publish port 5173 over https and note its origin, for example `https://wallet-dev.ngrok.app`.
2. [A] Write the origin into `packages/web-wallet/.env.local`, which git ignores. A running dev server restarts itself when the file changes. A shell export also works, and wins over the file.
   ```shell
   echo SANDBOX_PUBLIC_ORIGIN=https://wallet-dev.ngrok.app >> packages/web-wallet/.env.local
   ```
3. [A] `pnpm sandbox:up --wallet`. It starts only what is not running, so it is also the command to rerun after the machine restarts. A run started while another is going waits for it.
4. Open the public URL.

Treat the URL as a secret. Anyone who has it can read this checkout's source through the dev server and call the sandbox's anvil, node, config service and resolver, so share it only with people who may read the repository.

With `SANDBOX_PUBLIC_ORIGIN` set, the dev server (`packages/web-wallet/serviceMounts.ts`):

- accepts the public host, which vite's host check otherwise refuses with 403. A forwarder that rewrites `Host` to `localhost:5173`, as Capy's does, gets the page either way, but without the next point every sandbox request goes to the viewer's own `localhost`;
- runs a script before the app that sends each request for a loopback service to the path the dev server always serves it at on its own origin: `/svc/node` (8080), `/svc/l1` (8545), `/svc/config` (8083), `/svc/resolver` (5070), `/svc/account` and `/svc/enclave`;
- uses the public host as the passkey RP. A local build may name any host outside zk.money; a deployed environment's RP cannot change ([browser passkey RPs](account/web-passkey-rps.md)).

The profile, the Oxide manifest and the chain keep their `localhost` URLs, because the sandbox writes the manifest's resolver gateway URL into the operator record on L1, and SIPA discovery still matches that URL for a `sandbox.json` written before the manifest named its `resolverOperator`. So only where a request goes changes. Analytics has no mount: point `VITE_ZKMONEY_API_URL` at `/svc/usage` and `ANALYTICS_TARGET` at `http://localhost:5090`.

`sandbox:up --wallet` binds the dev server to 127.0.0.1, which a tunnel or port forwarder on the same machine dials. A plain `pnpm dev` binds vite's default `localhost`, which can be `::1` alone, so start it with `--host 127.0.0.1` behind a tunnel, or `--host` for a proxy in another network namespace such as a container.

Only the dev server reads `SANDBOX_PUBLIC_ORIGIN`: a build, `vite preview` and the e2e suites in the same checkout still serve at localhost. Remove the line to go back to `http://localhost:5173`. Under public mode that page still works, but its passkeys belong to the public host.

Every long-lived service `sandbox:up` starts runs in a session of its own (`DETACH` in `packages/tooling/sandbox-env/scripts/dev-env/lib.sh`), so the stack outlives the terminal, CI step or agent session that started it. `nohup` alone does not hold: node resets SIGHUP to its default at startup. To check that the wallet is up, use `curl -sf http://localhost:5173/`.

## 3. Check the stack

`sandbox:up` exits non-zero when anything is missing. [A] Re-check at any time:

```shell
for p in 8083/health 5060/health 5070/health 5090/health; do
  printf '%-12s %s\n' "$p" "$(curl -s -m 3 -o /dev/null -w '%{http_code}' http://localhost:$p)"
done
pgrep -f oxide-relayer.js >/dev/null && echo "relayer      up" || echo "relayer      DOWN"
```

A dead resolver or relayer never shows in the UI: the deposit is accepted and never arrives.

The manifest has one deployment, label `sandbox`, with two bridges in one forwarding table: Sky savings' sUSDS (`brg-susds-sandbox`), then DAI (`brg-dai-sandbox`), the fee token. Its `features` entry `fea-sky-sandbox` names the Sky withdrawal executor and escrow factory. `OXIDE_SANDBOX_SKY=0 pnpm sandbox:up` deploys DAI alone. [A] Read both rows of the table:

```shell
M=packages/backend/config-service/generated/oxide/sandbox.json
jq '.deployments[-1] | {label, forwardingTable, feeToken, bridges: [.bridges[] | {bridgeId, token, portal}], features}' $M
TABLE=$(jq -r '.deployments[-1].forwardingTable' $M)
for token in $(jq -r '.deployments[-1].bridges[].token' $M); do
  cast call $TABLE 'rowFor(address,uint8)(address,address,uint128,uint128)' $token 1 --rpc-url http://127.0.0.1:8545
done
```

Each row prints its bridge's portal, the beneficiary (the stand-in FPC funder, anvil #1 `0x70997970…79C8`), the beneficiary fee and the sweep tip: no beneficiary fee on DAI, 0.01 sUSDS (`10000000000000000`) on sUSDS. `pnpm --dir packages/sdk test:paylink-relayer test/sandbox/forwardingTable.relayer.test.ts` checks the same against the live sandbox.

## 4. Onboard

1. Browser: open `http://localhost:5173/claim/<handle>`. Write the handle down.
2. **Unlock access** → **Deposit** → create the passkey. On a laptop the browser offers a phone or a security key; either works.
3. **Continue** → copy the deposit address with the wallet's copy button.
4. [A] Fund the registration deposit (15 DAI standard; 5 DAI for an earned tag):
   ```shell
   pnpm fund:sipa --sipa <deposit address> --amount 15
   ```
   It prints `sendEmptyTx` lines while it drives blocks until the sweep; that is expected. What the registration fee leaves is a deposit to the account; a frozen-source migration refunds it like any other.
5. Browser: **All set!** → **Help improve zk.money** → **No thanks** → Home.

## 5. Fund

1. [A]
   ```shell
   pnpm fund:sipa --tag <handle> --amount 100
   ```
   It resolves the tag's SIPA, mints test DAI to it and drives blocks until the relayer sweeps it: one to two minutes. The wallet credits the amount less the 0.25 DAI deposit fee.
2. Alternative, Browser: **Receive** → **Deposit from wallet**, with the browser wallet on anvil account #0 (`0xf39F…2266`), chain 31337. The mint is minter-gated.

## 6. Worked example: swap-on-withdraw

1. Browser: **Withdraw** → L1 recipient → **Receive as** USDC, USDT or ETH → wait for the estimate → confirm. Use a recipient you don't sign with, such as anvil #1 (`0x70997970C51812dc3A010C7d01b50e0d17dc79C8`). Anvil #0 publishes blocks and is the tipped relayer, so its balance moves for unrelated reasons.
2. Expect the relayer to run the swap within a couple of 30 s polls of the release.

| Receive as | Sandbox rate, applied to the swap input (amount less the record's `swapRelayerTip`) |
| --- | --- |
| USDC, USDT | × 0.99 (mock 3pool) |
| ETH | × 0.99 × 1/3000 (mock 3pool, then the mock router at the $3,000 feed stub) |
| DAI | 1:1, direct withdrawal, no escrow |

3. [A] Verify the payout:
   ```shell
   RPC=http://127.0.0.1:8545
   FACTORY=$(jq -r '.deployments[-1].swapEscrowFactoryV2' packages/backend/config-service/generated/oxide/sandbox.json)
   cast logs --from-block 0 --address "$FACTORY" 'EscrowExecuted(address,address)' --rpc-url $RPC
   cast run <EXECUTION_TX> --rpc-url $RPC | grep -E 'fallback\{value|transfer\('
   ```
   ETH pays with a plain call (`<RECIPIENT>::fallback{value: …}` in the trace); stables show a `Transfer`. The DAI transfer to the tip recipient equals `swapRelayerTip`.

**If the swap does not run.** The escrow is permissionless; the wallet's **Run swap manually** does the same after five minutes. Read the record in the DevTools console of an e2e build with `await __zkmWalletStorage.read("obsidion.<id>.acct/withdrawals/<localId>")` (the keys are listed by `__zkmWalletStorage.keys()`), then:

```shell
pnpm --filter @obsidion/sandbox-env exec tsx scripts/executeSandboxSwapEscrow.ts <swapOutput> <recipient> <swapRecoveryCommitment> <swapRelayerTip> <swapNonce>
```

It needs `swapEscrowLayout: "v2"` and prints `SWAP_OUTPUT_DELTA` and `RELAYER_TIP_PAID`. `ESCROW_DAI: 0` means the release has not landed or the relayer already ran it. The automated check is `e2e/bridge/withdraw-swap.spec.ts`.

## 6b. Worked example: migrate from a frozen portal (one rollup)

The wallet refunds its notes and deposits from frozen portal A and settles them on portal B.

1. [A] §2 step 1 (fresh chain) and §2b step 3 (refund circuits).
2. §4 onboard, §5 fund.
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
   A portal freezes only once its rollup is no longer its registry's canonical one, so the script first makes a stand-in rollup canonical there; the nodes keep running their own rollups. A's other bridges (sUSDS) freeze with it, also on a rerun once A is frozen: a live one leaves the wallet unable to check the old funds, and the mock TEE refunds none of theirs. `--unprocessed-after <L1 tx hash>` instead leaves that transaction's portal deposit unprocessed: it freezes before a checkpoint absorbs the deposit, mines L1 past its finality, and prints whether it froze unprocessed. It refuses once a checkpoint has absorbed the deposit. On one rollup, step 5's deploys are L2 activity after any earlier deposit, so §6c is where to leave one unprocessed.
7. [A] Deploy the migration feature for A on B (§6c step 5's command). You can deploy it before or after the freeze (step 6): the subsidy pays only after A is frozen. A frozen source moves only through it: until the manifest lists it, the wallet lists A's funds as waiting ("… can upgrade once the new version is ready") and offers no upgrade. The wallet reads the manifest again every 30 s, so no reload is needed once the feature is in.
8. Browser: reload, or wait for the feature to be read → **Upgrade now** → approve each passkey prompt: the tag moved with the roll, so first the record update, then one per refund batch of the account's own funds (two here: the notes, the deposit); the link's refund needs no prompt. Nothing asks for a deposit. If the tag is already current, there is no record update prompt.
9. Browser: reload. There is no migration prompt.

Expect the tag to settle about two minutes after the last approval, and the refunds to reach B about two minutes after that. B receives the notes, the deposit and the open link's escrow in full: the migration subsidy pays the relayer, and a direct deposit pays no fee.

**Verify the payout independently:** [A]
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
`WithdrawalOrRefund`'s first topic is the flow (`1` = frozen-notes refund, `2` = frozen-deposit refund, `3` = unprocessed-deposit refund) and its third the recipient. A deposit's third `Deposit` field is its key; feed it to `node_getL1ToL2MessageCheckpoint` (below) — the checkpoint its message is assigned to, built or not. At or below the freeze checkpoint means a frozen deposit, above it unprocessed:
```shell
curl -s localhost:8080 -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","method":"node_getL1ToL2MessageCheckpoint","params":["<KEY>"],"id":1}'
```
`cast logs` prints raw hex; decode an amount with `cast abi-decode "x()(uint256,bytes32,uint256)" <data>`. Two relations must hold:
- Per refund batch, A's refund goes to `$EXECUTOR`, and B's deposit in the same transaction = A's refund: the migration executor deposits the whole amount under the account's commitment.
- A's DAI balance = everything A ever deposited minus everything A ever refunded (deposits waiting on L1 finality, and whatever no batch affords).

## 6c. Cut over to a second rollup with the source frozen

Portal A stays frozen on rollup 1 (:8080); B goes on rollup 2 (:8081). The user signs in on rollup 2 with an account still bound to rollup 1, and the wallet refunds A's notes through rollup 1's node.

1. §6b steps 1–4.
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

Verify the payout: §6b's **Verify the payout independently**, unchanged — A and B's L1 state lives on the one anvil both rollups share.

To stop: Ctrl-C [D] and [C], then [A] `pnpm sandbox:down`, which stops both networks. A later `sandbox:up` writes a one-version profile again.

Automated:
- [A] All of §6c, operator steps included, in a browser (about 11 min):
  ```shell
  pnpm sandbox:down --wipe && pnpm sandbox:up --no-ticker
  pnpm --filter @obsidion/web-wallet test:e2e:qa:two-rollup
  ```
  `QA_REFUSE_SECOND=1` refuses the second prompt, `QA_RELOAD_PREPARING=1` reloads while approving, and `QA_CLOSE_PREPARING=1` closes the dialog during the last proof; each run checks that no approval is asked twice.
- The SDK-level run is `test:e2e:metadata-settlement` in `packages/front-core`, with `METADATA_SOURCE_NODE_URL` set to rollup 1 and `AZTEC_NODE_URL` / `AZTEC_NODE_ADMIN_URL` to rollup 2. CI runs the same modes on two light nodes on one L1 sim, with no sandbox: `METADATA_TWO_ROLLUP=1 packages/front-core/scripts/run_test.sh test/e2e/metadataSettlement.e2e.ts`.
- `METADATA_V5_SOURCE=1` on the same command migrates from Oxide's v5 release instead. Oxide's v5 source runner starts its own Aztec 5.2.0 rollup on the sandbox's anvil, and the wallet's v5 bundle refunds it in a headless browser. Fetch or build that bundle first ([generation-v5](../packages/generation-v5/README.md)). Only `aztec start --local-network` must run.

## 6d. Email paylink withdrawals

1. [A] `CLAIMFPC_GAS_REPORT=1 pnpm --filter @obsidion/sdk test:sandbox test/fpc/claimFpcPaylinkExit.sandbox.test.ts` covers direct and email voucher creation, account-free email cash-out and registered email withdrawal, and asserts exact recipient ERC20 deltas.
2. [A] `pnpm --filter @obsidion/sdk test:sandbox test/paylink/email/l1-claim.sandbox.test.ts` runs a real proof for address A against destination B.
3. Browser smoke, with a permitted Google account and a client ID the link's registry accepts: create a vouchered email link, open it signed out, enter an Ethereum address, verify with Google and confirm. The withdrawal reaches `done`, and the recipient's ERC20 delta equals the escrow amount less tips. Repeat signed in, and with an unvouchered link.
4. Also try: wrong email, closing the popup, editing the address after verifying, closing during proving, reopening the link after mining. Nothing is consumed before the final confirmation, and a reopened mined link shows the saved withdrawal. Keep JWTs and proofs out of logs and screenshots.

## 7. Tear down

[A]

```shell
pnpm sandbox:down            # keeps chain state; a warm re-up is fast
pnpm sandbox:down --wipe     # also drops the manifest, .env.sandbox files, relayer sqlite, resolver data, postgres volumes and logs
```

Teardown exits non-zero while a sandbox port still has a listener. It polls for `SANDBOX_PORT_RELEASE_TIMEOUT` seconds (default 10) first.

## 8. Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| "Couldn't claim your tag. Bad Gateway"; vite logs `http proxy error: /domain/sign … ECONNREFUSED` | [B] started without `ACCOUNT_SERVICE_TARGET`, so the proxy targets 8060 | restart [B] with the §2 command |
| `fund:sipa` keeps sending empty txs and the wallet never credits | funded an address the wallet isn't waiting on | fund the address from the wallet's copy button |
| Deposit accepted, never credited; resolver logs `broadcast failed … Insufficient fee payer balance` | the resolver's L2 account ran out of fee juice | [A] `pnpm --filter @obsidion/sandbox-env oxide:sandbox:fund-resolver` |
| Registration deposit stuck "Waiting to be swept"; relayer logs `deposit_sweep_deferred` / `gas_estimate_failed` | the claim expired (`RegistrationController__TermsExpired()`); the ticker runs the chain clock fast | claims are signed with a 24h window (`OXIDE_ACCOUNT_DOMAIN_VALIDITY_WINDOW_SECONDS`); on an older stack, restart and onboard again |
| The wallet refuses to prove a refund (stub circuit) | refund circuits not extracted | §2b step 3 |
| Blank page, or a `SyntaxError` / "sourcemap points to missing source files" | stale `dist` from another branch or pin | §2b |
| Nothing on 5070; `servers.log` says `all mode requires OXIDE_RESOLVER_REDIS_URL` | no redis | start Docker; the launcher runs redis from `packages/tooling/sandbox-env/resolver-service/docker-compose.yml` |
| `servers.log` says `error: unknown option '--env-registry'` | `oxide-relayer/run.sh` drifted from the vendored relayer CLI | rename the flag in `run.sh`; see `runtime/yarn-project/oxide-relayer/src/cli/options.ts` |
| `fund:sipa` errors `at/below deposit fee` | amount under the 0.25 DAI fee | raise `--amount`, or pass `--allowBelowFee` |
| `no wallet is registered as "<tag>.sandbox.oxide"` | tag never claimed, or a different handle | check the handle, or pass `--sipa <address>` |
| Withdrawal burns, nothing lands on L1; relayer logs `l1_operation_deferred` (`evaluation_error` / `unprofitable`) | stack deployed before the relayer price-feed etch | [A] §2 step 1, or run the escrow by hand (§6) |
| Deposits and messages hang with no error | nothing produces L2 blocks | [A] `pnpm --filter @obsidion/sandbox-env sandbox:drive-blocks` (`AZTEC_NODE_URL=http://localhost:8081` for rollup 2) |
| Onboarding reverts `AA23` | anvil without the P256 precompile | restart anvil with `--odyssey` (Foundry ≤1.3) or `--hardfork osaka` |
| Services point at dead contracts after a chain restart | stale generated manifest | [A] §2 step 1 |
| After login to a v5 source, `Failed to fetch dynamically imported module` for `generations/v5/index.js`; vite warned `The Aztec v5 source generation is not built` | no v5 bundle in this checkout, so the dev server returns the HTML page for the import | fetch or build the bundle, then restart [B] with `REQUIRE_SOURCE_GENERATIONS=true` (the dev server reads the bundle only at startup); see [Local migration setup](../packages/tooling/sandbox-env/README.md#local-migration-setup) |
| The public URL answers `Blocked request. This host ("…") is not allowed` | `SANDBOX_PUBLIC_ORIGIN` is unset or names another host | §2c step 2 |
| At the public URL, passkey creation fails with `SecurityError` about the RP ID | the page is open at a host other than `SANDBOX_PUBLIC_ORIGIN`, such as `localhost` | open the URL `SANDBOX_PUBLIC_ORIGIN` names |
| With `SANDBOX_PUBLIC_ORIGIN` set, the dev server stops with `VITE_PASSKEY_RP_ID "…" conflicts with local: expected localhost` | passkey-web's `dist` predates the local RP rule; the vite config loads it once per process | [A] `pnpm build:passkey-web`, then stop [B] and start it again |
| `oxide:sandbox:deploy` fails `ERR_MODULE_NOT_FOUND` for `noir-contracts.js/dest/Broadcaster.js` | the generated Oxide bindings are absent; `build:tooling` does not build them | [A] `pnpm sandbox:up`, whose step 3 builds them |

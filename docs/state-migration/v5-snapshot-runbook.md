---
title: v5 snapshot runbook
---

# v5 snapshot runbook

This runbook moves the wallet's reads of the frozen v5 rollup from the v5 archive node to a hosted snapshot. Complete it for every tier before the node operators stop the v5 archive node. The snapshot service is Oxide's `yarn-project/snapshot-service`. The wallet reads v5 through one URL. Once wallet PR #4067 is deployed, the `v5Snapshot` feature in the tier's features document sets that URL, so a publish switches it with no redeploy. Before that, the switch is a settings change and a redeploy ([where the URLs come from](../web-wallet/custom-endpoints.md#where-the-urls-come-from), [another rollup](metadata-migration.md#another-rollup)).

**Status: capture, verify and serve rehearsed on mainnet v5 on 2026-11-13 and 2026-11-14.** The rehearsal ran the CLI with Node, not the Docker image, and captured from the pruned `mainnet-v5` node with a gateway key. [Measurements](#measurements) holds its results. Nobody rehearsed the hosting, the URL switch, the recovery check or a Sepolia capture. The commands come from the service README, CLI source and Dockerfile at the head of the Oxide `v5-pinned` stack (Oxide PR #1621), and from this repository's workflows.

## Frozen v5 sources per tier

The table lists what the wallet and Oxide repositories state. It does not list live values.

| Tier | L1 chain | Frozen v5 source portals | Source of the portal addresses | Setting that supplies the v5 node URL |
| --- | --- | --- | --- | --- |
| `prod` | Ethereum mainnet (`1`) | DAI `0xdf410ad448a0f7165181fbdb32f8896f4a0d9449`, sUSDS `0xd7ae00b91ba0b8e0240b22cd75fe447d177c260f` | `vendor/oxide/environments/deployments/seeds/v6-prod/features/fea-migdai-v6.json` and `fea-migsusds-v6.json` (`sourcePortal`) | Secret `WEB_WALLET_V5_ARCHIVE_NODE_URL` in GitHub environment `production` |
| `staging` | Sepolia (`11155111`) | TST `0x12e9bf217cf5566bb82253c54400798205e1be62`, sUSDS `0xe980bd03226ee772051f384bbe4570303bf7848b` | `vendor/oxide/environments/deployments/seeds/v6-staging/features/fea-migv12-v6b.json` and `fea-migv12sky-v6b.json` | Secret `WEB_WALLET_V5_ARCHIVE_NODE_URL` in GitHub environment `staging` |
| `dev` | Sepolia (`11155111`) | None named | `vendor/oxide/environments/deployments/seeds/v6-dev/features/` holds no migration feature | Secret `WEB_WALLET_V5_ARCHIVE_NODE_URL` in GitHub environment `dev` |
| `playground/<deployment>` | Sepolia (`11155111`) | The portal of that deployment's promoted v5 profile, when it has one | Not in a repository. Each deployment's v6 profile records it in `shared.previousGenerationProfile` | Workflow input `v5_archive_node_url`, else SSM `/obsidion/plyg/deployments/<deployment>/overrides/web-wallet/V5_ARCHIVE_NODE_URL`, else SSM `/obsidion/plyg/defaults/web-wallet/V5_ARCHIVE_NODE_URL`, else variable `PLYG_V5_ARCHIVE_NODE_URL` ([identity and inputs](../named-deployments.md#identity-and-inputs)) |
| PR previews | Follows `WEB_WALLET_PREVIEW_NETWORK` | Same as the tier whose profile the preview reads | Not in a repository | Variable `WEB_WALLET_PREVIEW_V5_ARCHIVE_NODE_URL` in GitHub environments `Preview` and `preview-prod` |
| Desktop | Same as its `staging` or `prod` target | Same as its target | Same as its target | The target environment's `WEB_WALLET_V5_ARCHIVE_NODE_URL`, baked by `release-web-wallet-desktop.yml` |

Every tier resolves the URL in the same order (`mergeProfileConfig` in `packages/web-wallet/src/config/env.ts`): the old-network node saved in Settings, then the `nodeUrl` of the `v5Snapshot` feature in builds with wallet PR #4067, then the baked `VITE_V5_ARCHIVE_NODE_URL`, then the `nodeUrl` of each retired profile version. The build sends `VITE_V5_ARCHIVE_NODE_API_KEY`, else `VITE_NODE_API_KEY`, as `x-api-key` to the default old-network node only, and never to the `v5Snapshot` node.

The repositories do not state these facts. Get each one before the capture.

- **The v5 rollup address and version of each source portal.** No `prod-v5` profile is committed. Read `ROLLUP()` and `ROLLUP_VERSION()` from each portal on L1.
- **Whether a tier's two source portals share one v5 rollup.** One snapshot serves one rollup. On 2026-11-13 both mainnet portals pointed at rollup version `4248422647`, and both Sepolia portals at `1821665230`. Read both portals again before the capture. If they differ, two snapshots are necessary, and the baked URL replaces the node of every retired version. In that case this runbook does not apply as written. An untested route is to leave the secret unset and publish each retired profile version with its own snapshot as `nodeUrl`. That route needs a decision first.
- **The current v5 archive node URL of any tier.** The values are GitHub secrets and SSM parameters. `TESTNET_NODE_URL` in `packages/core/src/constants/index.ts` is `https://testnet-v5-archive.rpc2.aztec-labs.com`. `packages/desktop-download-web/content/run-a-relayer.md` names `https://testnet-v5.rpc2.aztec-labs.com` beside portal `0x12e9…` and `https://canonical.mainnet.rpc.aztec-labs.com/` beside portal `0xdf41…`. Treat all three as hints.
- **Whether `packages/backend/config-service/profiles/staging-v5.json` describes a frozen source.** It names rollup version `1821665230`, portal `0x92308cE04e2416f20b03e941a14F9238C3603334` and node `https://v5.testnet.rpc.aztec-labs.com`. That portal is neither staging source portal above. Read the published `profiles/v5/current.json` of the tier instead.
- **Whether `dev` or any playground deployment holds a frozen v5 source.** Read `shared.previousGenerationProfile` in the tier's published v6 profile.
- **Whether the v5 rollup still produces blocks, and the date the archive node stops.** Ask the node operators.
- **The gateway key for the tier's node.** The `rpc2.aztec-labs.com` hosts answer 403 without an `x-api-key` key. The rehearsal key works on the mainnet hosts only. Sepolia needs a key for its own hosts.

## Prerequisites

1. Get the answers to the list above for the tier.
2. Get a v5 node URL and its gateway key. A pruned full node works with `--genesis-from-config`, because the node's archiver keeps every block body. The rehearsal used the pruned `mainnet-v5` node.
3. Get an L1 RPC URL with full log history for the tier's L1 chain. Public RPCs cap or prune log queries. The capture retries a failed L1 read six times over about one minute. Infura and `rpc.mevblocker.io` both rate-limited the rehearsal.
4. Use a host with Docker and a persistent disk of at least 10 GB for mainnet. Do not write a snapshot to a RAM file system such as `/tmp`. The mainnet snapshot is 1.9 GB after the capture and 4.6 GB after the first serve. `verify` builds scratch trees as large as the snapshot's own trees, and it used 4 GB of memory.
5. Build the service from the Oxide `v5-pinned` line. Until the stack merges, build the head of Oxide PR #1621, which holds #1266, #1609, #1615, #1620 and #1621. After it merges, build `v5-pinned` at the merge commit. The Dockerfile needs a bootstrapped tree, and no workflow publishes the image. `./bootstrap.sh` builds Oxide's Noir projects, L1 contracts and TypeScript, so it needs Oxide's toolchain for Aztec 5.2.0.

   ```sh
   git clone https://github.com/aztec-labs-eng/oxide.git && cd oxide
   git fetch origin pull/1621/head && git checkout FETCH_HEAD
   ./bootstrap.sh
   export OXIDE_SHA=$(git rev-parse --short HEAD)
   docker build -f yarn-project/snapshot-service/Dockerfile -t snapshot-service:v5-$OXIDE_SHA .
   ```

6. Set the variables that the later commands use. Use one snapshot name for each rollup. The capture sends `AZTEC_NODE_API_KEY` as `x-api-key`, over HTTPS only.

   ```sh
   export SNAPSHOT_DIR=/data/snapshots/<tier>-v5
   export IMAGE=snapshot-service:v5-$OXIDE_SHA
   export AZTEC_NODE_URL=<v5 node URL>
   export AZTEC_NODE_API_KEY=<gateway key>
   export L1_RPC_URL=<L1 RPC URL with full history>
   ```

A snapshot is locked to the Aztec release that captured it. Capture, verify and serve a v5 snapshot with this Aztec 5.2.0 build only.

## Capture the snapshot

Run the capture while the archive node is up. Capture into an empty directory: an older capture has no contract indexes, and the wallet needs them.

1. Create the empty directory.

   ```sh
   mkdir -p "$SNAPSHOT_DIR" && [ -z "$(ls -A "$SNAPSHOT_DIR")" ] && echo empty
   ```

2. Run the capture. The container reads `AZTEC_NODE_URL`, `AZTEC_NODE_API_KEY` and `L1_RPC_URL` and writes to `/data`. `--genesis-from-config` builds the genesis prefill from config instead of reading world state at block 0, which a pruned node cannot serve.

   ```sh
   docker run --rm -v "$SNAPSHOT_DIR":/data -e AZTEC_NODE_URL -e AZTEC_NODE_API_KEY -e L1_RPC_URL \
     "$IMAGE" capture --genesis-from-config
   ```

   The rehearsal ran the equivalent command without Docker:

   ```sh
   snapshot-service capture --node-url "$AZTEC_NODE_URL" --l1-rpc "$L1_RPC_URL" --data-dir "$SNAPSHOT_DIR" \
     --genesis-from-config
   ```

   If the capture stops with `The supplied genesis prefill builds archive root <x>`, the network prefunded accounts at genesis. Add `--prefunded-account <address>` for each one. The mainnet capture needed none.

3. Record the last log line: `Snapshot pinned at block <n>, checkpoint <c>, aztec 5.2.0`. The mainnet rehearsal logged `Snapshot pinned at block 160735, checkpoint 139329, aztec 5.2.0`, with 3,492 L1-to-L2 messages.

The capture pins itself at the node's proven tip. `--pinned-block <n>` pins at another block. A pin at the freeze block makes the root comparison direct, and it leaves out L2 history after the freeze. If the capture stops, run the same command again. It continues from where it stopped. If the L1 log scan fails or stalls, add `--from-l1-block <n>` with an L1 block before the rollup's deployment. If the node still produces blocks, run the capture again after the last block. A rerun with a higher pin extends the capture, and the service refuses a lower pin.

The mainnet capture took about 25 minutes of run time over several restarts. The restarts came from L1 rate limits before the retry fix.

A warning that `The L1 Outbox holds no root covering checkpoint <n>` means that L1 holds no Outbox root for that epoch. The mainnet capture logged 4,084 of these warnings for epochs with no L2-to-L1 messages, and each epoch with messages had its root. The snapshot is sound. Withdrawals in the last checkpoints before the freeze recover through the frozen-notes refund.

## Verify the snapshot

1. Run `verify`. It replays every block and exits 1 when the snapshot does not verify. It does not change the snapshot.

   ```sh
   mkdir -p "$SNAPSHOT_DIR.scratch"
   docker run --rm -v "$SNAPSHOT_DIR":/data -v "$SNAPSHOT_DIR.scratch":/scratch "$IMAGE" verify --scratch-dir /scratch
   ```

   Without `--scratch-dir`, `verify` builds its scratch trees beside the data directory. In the container that is the root file system, not the persistent disk.

   On mainnet the world-state replay of all 160,735 blocks took 95 minutes on one core and matched every header. `verify` prints no progress line while it replays. The private-log read-back took 20 seconds. Oxide PR #1621 fixes a false failure in that read-back for a block that reuses a tag, so a build without #1621 refuses a sound mainnet snapshot at block 4061. The rehearsal did not run a full `verify` with #1621.

2. Record the pinned archive root that `verify` logs.
3. Read the freeze state of each source portal from L1. `PORTAL` is one address from the table.

   ```sh
   cast call "$PORTAL" '$frozen()(bool)' --rpc-url "$L1_RPC_URL"
   cast call "$PORTAL" '$freezeCheckpointNumber()(uint256)' --rpc-url "$L1_RPC_URL"
   cast call "$PORTAL" '$freezeArchive()(bytes32)' --rpc-url "$L1_RPC_URL"
   ```

4. Compare the roots. `$frozen` must be `true` for each source portal. A snapshot that verifies is self-consistent, and a fabricated chain also verifies. Each portal records its own freeze checkpoint, so compare once for each portal. When the pinned checkpoint equals `$freezeCheckpointNumber`, the pinned archive root must equal `$freezeArchive`. When the pin is later than the freeze, compare the archive root at the freeze checkpoint instead. This runbook does not give a rehearsed command for that second case.
5. Serve the snapshot on a local port. The first serve builds the world-state trees with one pass over every block, and it answers no request until it finishes. It logs `Building snapshot world state from block <a> to <b>` and then no progress line until `Serving snapshot pinned at block <n>`. On mainnet the rebuild of blocks 9,005 to 160,735 took 2 hours 6 minutes on a shared host. Do not stop the container during that silence. A later start reuses the trees and took 1 second.

   ```sh
   docker run --rm -p 127.0.0.1:8081:8080 -v "$SNAPSHOT_DIR":/data "$IMAGE" serve
   ```

6. Probe the 26 methods that the service registers. A parameter error passes. `Method not found` fails. This loop checks only that each method exists. The rehearsal called all 26 methods with real parameters on the mainnet snapshot. Every method answered with data. 22 answers were byte-identical to the live node, and the other 4 differed only by chain progress: the tip, the block number, the fee and the node's `enr`.

   ```sh
   for m in getNodeInfo getL1ContractAddresses getChainTips getCurrentMinFees getContract getContractClass \
     getPublicStorageAt getNullifierMembershipWitness getPublicLogsByTags getBlock getBlocks getBlockData \
     getBlockNumber getCheckpointsData getTxEffect getTxReceipt getPrivateLogsByTags \
     getBlockHashMembershipWitness getPublicDataWitness getL2ToL1Messages getL2ToL1MembershipWitness \
     getL1ToL2MessageCheckpoint getL1ToL2MessageMembershipWitness getNoteHashMembershipWitness \
     getLowNullifierMembershipWitness findLeavesIndexes; do
     printf '%s: ' "$m"
     curl -s -X POST http://127.0.0.1:8081 -H 'Content-Type: application/json' \
       -d "{\"jsonrpc\":\"2.0\",\"method\":\"aztec_$m\",\"params\":[],\"id\":1}" | head -c 200; echo
   done
   ```

7. Compare `aztec_getNodeInfo` from the snapshot with the same call on the archive node. The rollup version and the L1 contract addresses must match.

The snapshot refuses one method that the v5 wallet calls, `getPredictedMinFees`, and the wallet SDK then falls back to `getCurrentMinFees`. The wallet reads E2E in wallet PR #3940 records every refused method, and in local runs it found no other. The [recovery check](#check-recovery-in-a-fresh-browser) confirms this on the tier.

## Host the snapshot

Hosting has no owner and no infrastructure yet. The [hosting proposal](#hosting-proposal) describes one way to run it. The wallet needs these properties from any host:

- The URL is HTTPS. The wallet page is HTTPS, so the browser blocks a plain HTTP endpoint.
- The browser can call it. The service answers every origin and holds no credentials.
- The served directory is the one that passed `verify`. Copy the directory as a whole, then run `verify` on the copy.
- The data directory is writable on the first serve, because that serve builds `world_state/` inside it.
- A proxy or gateway in front of the service passes every JSON-RPC method through, including methods that the service does not serve. The wallet SDK falls back from `getPredictedMinFees` to `getCurrentMinFees` only on the service's `Method not found` error.

Run the probe loop against the public URL after the host is up. The feature switch sends no key, so the host must answer without one. The redeploy fallback can send a key: for that route, check that the preflight allows `x-api-key`. This command was not run.

```sh
curl -si -X OPTIONS https://<snapshot host>/ -H 'Origin: https://wallet.<zone>' \
  -H 'Access-Control-Request-Method: POST' -H 'Access-Control-Request-Headers: content-type,x-api-key' | grep -i '^access-control'
```

## Switch the URL with the features document

Use this route on a tier once wallet PR #4067 is deployed there. Do one tier at a time, lowest first: playground or dev, staging, then prod. Complete the [recovery check](#check-recovery-in-a-fresh-browser) on a tier before the next tier.

1. Add the feature to the tier's committed features document, `packages/backend/config-service/features/<profileId>.json`, for example `prod-v6.json`. `dev` has no document yet, so create `dev-v6.json` from `staging-v6.json` with an empty `features` object first.

   ```json
   "v5Snapshot": { "nodeUrl": "https://<snapshot host>" }
   ```

2. Merge the change to `main`. Git is the record of every published document.
3. Publish the document from that commit with the tier's AWS credentials. Run the dry run first. The script reads the tier's store, distribution and live profile, validates the document strictly against the registry of the checkout, and writes only `features/<generation>/current.json`. A checkout without PR #4067 refuses `v5Snapshot` as an unknown feature. Off sandbox, the URL must be HTTPS.

   ```sh
   MANIFEST_AZTEC_VERSION=v6 packages/tooling/deployctl/bash/config_profile/publish_features.sh <dev|staging|prod> --dry-run
   MANIFEST_AZTEC_VERSION=v6 packages/tooling/deployctl/bash/config_profile/publish_features.sh <dev|staging|prod>
   ```

4. Confirm the switch. Reload the wallet, sign in to an account with v5 funds, and find a request to the snapshot host in the Network panel. A request to it must carry no `x-api-key` header.

To switch back, revert the change on `main` and publish again with the same command.

The switch has these limits:

- A wallet reads the document at boot. A change reaches each open tab and desktop app at its next boot or reload. The store serves the document with `max-age=60`, and the publish invalidates it on the CDN.
- A wallet that cannot reach the document boots on the copy baked at build time. That copy is the committed document at the build's commit, so a build from before the switch has no feature and reads the archive node. A build from after the switch-on commit bakes the feature in.
- A desktop app set to boot from its shipped configuration reads only its baked copy.
- An old-network node that a user saved in Settings wins over the feature.
- A surface built before PR #4067 ignores the feature. Switch it with the [redeploy fallback](#switch-the-url-by-redeploy).
- Switching back to the archive node works only until teardown.

## Switch the URL by redeploy

Use this route only on a surface built before wallet PR #4067. Each step bakes a new URL into a build.

1. Record the values that the later steps change, for a rollback: the secrets `WEB_WALLET_V5_ARCHIVE_NODE_URL` and `WEB_WALLET_V5_ARCHIVE_NODE_API_KEY` of the tier (get them from their owner), the variables `WEB_WALLET_PREVIEW_V5_ARCHIVE_NODE_URL` and `WEB_WALLET_PREVIEW_V5_ARCHIVE_NODE_API_KEY` in `Preview` and `preview-prod`, and for playground every SSM entry named `V5_ARCHIVE_NODE_URL` under `/obsidion/plyg/defaults/` and each deployment's `overrides/`.
2. Set the URL. `gh` prompts for the value. If the snapshot host needs its own key, set `WEB_WALLET_V5_ARCHIVE_NODE_API_KEY` to it. Otherwise delete that secret, and do the same with `WEB_WALLET_PREVIEW_V5_ARCHIVE_NODE_API_KEY`.

   ```sh
   gh secret set WEB_WALLET_V5_ARCHIVE_NODE_URL --env <dev|staging|production> --repo aztec-labs-eng/obsidion-wallet
   ```

3. Redeploy the web wallet. A manual prod run from `main` permits only the backend and web wallet layers.

   ```sh
   gh workflow run deploy-new-version.yml --ref main -f target=<dev|staging|prod> \
     -f infra=false -f contracts=false -f backend=false -f web_wallet=true
   ```

4. Release the desktop app: push a `desktop-v<version>` tag, then publish the draft release. A version with a hyphen builds for `staging`, and a plain version builds for `prod`. The workflow runs only while `WEB_WALLET_DESKTOP_RELEASE_ENABLED` is `true`.
5. Set the preview variables.

   ```sh
   gh variable set WEB_WALLET_PREVIEW_V5_ARCHIVE_NODE_URL --env Preview --body <staging snapshot URL>
   gh variable set WEB_WALLET_PREVIEW_V5_ARCHIVE_NODE_URL --env preview-prod --body <prod snapshot URL>
   ```

6. For playground, set `/obsidion/plyg/defaults/web-wallet/V5_ARCHIVE_NODE_URL` in SSM, and remove or update each `defaults/v6/` and `overrides/` entry. Then run `Deploy Playground` for each deployment with a v5 source, with every layer but the web wallet turned off.

   ```sh
   gh workflow run deploy-plyg.yml --ref <deployment branch> -f deployment=<deployment> \
     -f oxide_manifest_url=<manifest URL> -f oxide_portal=<portal> -f manifest_aztec_version=v6 \
     -f infra=false -f contracts=false -f backend=false -f web_wallet=true
   ```

7. Confirm that the deployed wallet dials the new URL, as in step 4 of the feature switch.

An installed desktop app and an open tab keep the old URL until they update.

## Check recovery in a fresh browser

Run this check with the archive node unreachable from the browser. Before teardown, block the archive host in the browser's developer tools. The check needs two accounts that hold refundable v5 funds and v5 history on the tier: one for web and one for desktop. Reserve both before the web check. On `prod` those are real funds.

1. Open the tier's wallet in a new browser profile with no site data.
2. Open the Network panel and confirm that no request goes to the archive node host.
3. Sign in with the account's passkey.
4. Confirm the old balance. The upgrade dialog lists the funds that the v5 rollup holds for the account.
5. Confirm the history. Activity shows the account's v5 transfers, payment links, deposits and withdrawals.
6. Run one full refund into v6. Approve the upgrade and wait until the batch's deposit settles on v6.
7. Confirm that Home counts the refunded amount once and that Activity shows the upgrade row.
8. Record every `Method not found` from the console. Any method other than `getPredictedMinFees` fails the check.
9. Repeat steps 2 to 8 in the tier's desktop release with the archive host blocked. Use a second account that holds refundable v5 funds and v5 history.

`Couldn't read v5` or `Couldn't check your old funds` fails the check. Roll back while the node is still up. After a feature switch, revert the document and publish it again. After a redeploy, restore each value recorded in step 1 of [the redeploy fallback](#switch-the-url-by-redeploy), then redeploy each surface that it changed: web (step 3), desktop (a new tag, as in step 4), the open PR previews, which read the variables when they build, and each playground deployment (step 6).

## Teardown gate

The node operators stop the v5 archive node only when every line holds for every tier with a frozen v5 source.

- The capture finished after the rollup's last block, and its pin is recorded.
- `verify` exited 0. Each source portal reports `$frozen` as `true`, and the snapshot's archive root at that portal's `$freezeCheckpointNumber` equals its `$freezeArchive` on L1.
- A second copy of the snapshot directory exists on another disk or bucket, and `verify` passed on it.
- The public URL answers all 26 methods.
- Every surface reads the snapshot: through the published `v5Snapshot` feature on builds with wallet PR #4067, or through a redeploy and a desktop release on older builds.
- The fresh-browser recovery check passed on web and desktop with the archive node blocked.
- The wallet `v5-frozen` E2E passes in CI against a snapshot with the node stopped, history replay included. No CI job runs that test today: wallet PR #2714 adds it. Until it merges, this line cannot hold.
- The owner and lifetime of the snapshot endpoint are decided ([ZKM-2095](https://linear.app/aztec-labs/issue/ZKM-2095)).
- Every other consumer of the archive node has another source: `TESTNET_NODE_URL` in `packages/core/src/constants/index.ts`, `packages/contracts/test/artifacts/liveClassId.ts`, `packages/tooling/l2-contracts-deployer/scripts/refreshClaimFpcProfileEntry.ts` and the playground deploy inputs. Wallet PR #3933 moves the first three off the archive node.

After teardown no one can capture again. Keep the snapshot directory, the image and the Oxide commit for as long as the refund window is open.

## Dependencies that the snapshot does not replace

A snapshot holds the L2 history of one rollup. A v5 refund still needs each service below, and any one of them down blocks every v5 refund.

- **L1 history over the whole v5 window.** The wallet finds deposits from the L1 `Sweep` and `Deposit` logs and reads `ResolverOperatorUpdated` entries from the source metadata registry. The wallet's L1 RPC must serve logs from the v5 deployment block to the tip. The snapshot holds no copy of the L1 operator registry.
- **The v5 enclave and its registered key.** The source deployment's enclave co-signs every frozen refund, and the portal accepts only a key registered on the portal itself. Check a key with `isTeeActive(address)` on each source portal. The v5 portal has no `TEE_REGISTRY`.
- **The migration subsidy of each source.** The wallet sends a refund only when the subsidy pays its relayer.
- **The v5 source-generation bundle.** Each build downloads it from the `source-generations` release.
- **The retired v5 config profiles and artifact manifests.** The wallet follows `shared.previousGenerationProfile` to find each source.
- **A relayer on the destination rollup** for refunds that the user does not submit from an L1 wallet.

A snapshot also cannot accept transactions or run simulations, and it reports a transaction mined after its pin as dropped. Treat it as an RPC provider: it cannot forge a witness that L1 checks, and it can omit logs ([TA-1](../conventions/trust-assumptions.md#ta-1-l1-and-l2-endpoints-are-trusted)).

## Hosting proposal

**Oxide hosts the service. Oxide PR [#1630](https://github.com/aztec-labs-eng/oxide/pull/1630) drafts this setup, and nobody has applied it yet.** Its archive holds the snapshot directory after `verify`, `world_state/` included, so a new host serves within minutes and does not rebuild the trees.

- **Process.** Run the service's own image, one container for each v5 rollup: `docker run -d --restart unless-stopped -p 8080:8080 -v <snapshot dir>:/data snapshot-service:v5-<oxide sha> serve`. The image listens on `0.0.0.0:8080` and reads `/data`. Keep the snapshot on a persistent local disk, because the stores are LMDB files and the first serve writes `world_state/` beside them. Run the first serve before the host takes traffic, because on mainnet it took 2 hours 6 minutes, or copy a directory that already holds `world_state/`.
- **Image.** No workflow publishes the image. Push the image built in [Prerequisites](#prerequisites) to a private registry under an immutable tag that names the Oxide commit.
- **URL.** Give each rollup a stable HTTPS name that does not name a host or a release, for example `v5-snapshot.<zone>` for mainnet and `v5-snapshot.staging.<zone>` for Sepolia. Terminate TLS in front of the container. A stable name lets the host move without a wallet redeploy or a desktop release.
- **Gateway key.** The service has no authentication and answers every origin, which suits a public read-only endpoint. The feature switch sends no key, so leave the endpoint open. Only the redeploy fallback can send the wallet's `x-api-key`, so a gateway in front of the service then works. That fallback also sends the build's node key to an open endpoint, and the key is public in the bundle.
- **Limits.** Put a request rate limit and a body size limit in front of the service. Two open Oxide findings affect a public endpoint: OX-1440 (the service parses the body of an unknown route before it answers 404) and OX-1361 (one request can rebuild whole withdrawal epochs). Oxide PRs #1607 and #1608 fix them on `v5-pinned`, outside the #1621 stack. The server accepts bodies up to `50mb` by default.
- **Monitors.** Probe `aztec_getNodeInfo` and `aztec_getBlockNumber` from outside and alert when either fails or the block number differs from the recorded pin. Alert on the 5xx rate, container restarts and disk errors. Latency thresholds are unmeasured. Monitor the v5 enclave and the L1 RPC's log history with the same alert route, because a healthy snapshot does not make refunds work without them.
- **Recovery.** Keep a second verified copy of each snapshot directory. A lost directory cannot be captured again after teardown.
- **Owner: Oxide.** On [ZKM-2095](https://linear.app/aztec-labs/issue/ZKM-2095), David decided that Oxide hosts the snapshot service in Oxide's AWS accounts. Oxide PR [#1630](https://github.com/aztec-labs-eng/oxide/pull/1630) drafts that infrastructure ([OX-2536](https://linear.app/aztec-labs/issue/OX-2536)), and nobody applied it yet. The service code and the v5 enclave are also Oxide's. The URL setting, the redeploy and the user-facing failure copy are the wallet's.

## Measurements

Fill this table in during each production capture. The mainnet chain still produced blocks during the rehearsal, so the final `prod` capture waits for the freeze.

| Tier | Rollup version | Pinned block | Pinned archive root | Capture duration | Verify duration | First-serve duration | Directory size |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `prod` rehearsal, 2026-11-13 | `4248422647` | 160,735 (checkpoint 139,329) | not recorded: `verify` stopped on the false failure that #1621 fixes | about 25 minutes of run time | 95 minutes for the world-state replay, 20 seconds for the log read-back | 2 hours 6 minutes, 1 second on restart | 1.9 GB, 4.6 GB with `world_state/` (the hosting archive's contents) |
| `staging` | unmeasured | unmeasured | unmeasured | unmeasured | unmeasured | unmeasured | unmeasured |
| `prod` | unmeasured | unmeasured | unmeasured | unmeasured | unmeasured | unmeasured | unmeasured |

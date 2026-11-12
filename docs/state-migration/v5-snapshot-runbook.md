---
title: v5 snapshot runbook
---

# v5 snapshot runbook

This runbook moves the wallet's reads of the frozen v5 rollup from the v5 archive node to a hosted snapshot. Complete it for every tier before the node operators stop the v5 archive node. The snapshot service is Oxide's `yarn-project/snapshot-service`. The wallet reads v5 through one URL, so the switch is a settings change and a redeploy ([where the URLs come from](../web-wallet/custom-endpoints.md#where-the-urls-come-from), [another rollup](metadata-migration.md#another-rollup)).

**Status: not rehearsed.** Nobody ran this procedure against a real v5 deployment. The commands come from the service README, CLI source and Dockerfile at Oxide commit `1165561fc52cb8e5f2004f3e8ea71696562ad359`, and from this repository's workflows. Capture duration, verify duration, first-serve duration, snapshot size and request latency are all **unmeasured**. Record them in [Measurements](#measurements) during the rehearsal.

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

Every tier resolves the URL in the same order (`mergeProfileConfig` in `packages/web-wallet/src/config/env.ts`): the old-network node saved in Settings, then the baked `VITE_V5_ARCHIVE_NODE_URL`, then the `nodeUrl` of each retired profile version. The build sends `VITE_V5_ARCHIVE_NODE_API_KEY`, else `VITE_NODE_API_KEY`, as `x-api-key` to the default old-network node only.

The repositories do not state these facts. Get each one before the capture.

- **The v5 rollup address and version of each source portal.** No `prod-v5` profile is committed. Read `ROLLUP()` and `ROLLUP_VERSION()` from each portal on L1.
- **Whether a tier's two source portals share one v5 rollup.** One snapshot serves one rollup. Two rollups need two snapshots, and the baked URL replaces the node of every retired version. In that case this runbook does not apply as written. An untested route is to leave the secret unset and publish each retired profile version with its own snapshot as `nodeUrl`. That route needs a decision first.
- **The current v5 archive node URL of any tier.** The values are GitHub secrets and SSM parameters. `TESTNET_NODE_URL` in `packages/core/src/constants/index.ts` is `https://testnet-v5-archive.rpc2.aztec-labs.com`. `packages/desktop-download-web/content/run-a-relayer.md` names `https://testnet-v5.rpc2.aztec-labs.com` beside portal `0x12e9…` and `https://canonical.mainnet.rpc.aztec-labs.com/` beside portal `0xdf41…`. Treat all three as hints.
- **Whether `packages/backend/config-service/profiles/staging-v5.json` describes a frozen source.** It names rollup version `1821665230`, portal `0x92308cE04e2416f20b03e941a14F9238C3603334` and node `https://v5.testnet.rpc.aztec-labs.com`. That portal is neither staging source portal above. Read the published `profiles/v5/current.json` of the tier instead.
- **Whether `dev` or any playground deployment holds a frozen v5 source.** Read `shared.previousGenerationProfile` in the tier's published v6 profile.
- **Whether the v5 rollup still produces blocks, and the date the archive node stops.** Ask the node operators.
- **Whether the archive node needs a gateway key for a capture.** The capture CLI has no option for a request header.

## Prerequisites

1. Get the answers to the list above for the tier.
2. Get a v5 archive node URL that serves every block body from block 1. The build at `1165561f` refuses a pruned node. Oxide PR #1220 adds `--genesis-from-config` for a pruned node and is not in that build.
3. Get an L1 RPC URL with full log history for the tier's L1 chain. Public RPCs cap or prune log queries.
4. Use a host with Docker and a persistent disk. Do not write a snapshot to a RAM file system such as `/tmp`. The disk space a capture needs is unmeasured. `verify` builds scratch trees as large as the snapshot's own trees.
5. Build the service at the wallet-compatible commit. The Dockerfile needs a bootstrapped tree, and no workflow at that commit publishes the image. `./bootstrap.sh` builds Oxide's Noir projects, L1 contracts and TypeScript, so it needs Oxide's toolchain for Aztec 5.2.0. The build duration is unmeasured.

   ```sh
   git clone https://github.com/aztec-labs-eng/oxide.git && cd oxide
   git checkout 1165561fc52cb8e5f2004f3e8ea71696562ad359
   ./bootstrap.sh
   docker build -f yarn-project/snapshot-service/Dockerfile -t snapshot-service:1165561f .
   ```

6. Set the variables that the later commands use. Use one snapshot name for each rollup.

   ```sh
   export SNAPSHOT_DIR=/data/snapshots/<tier>-v5
   export IMAGE=snapshot-service:1165561f
   export AZTEC_NODE_URL=<v5 archive node URL>
   export L1_RPC_URL=<L1 RPC URL with full history>
   ```

A snapshot is locked to the Aztec release that captured it. Capture, verify and serve a v5 snapshot with this Aztec 5.2.0 build only.

## Capture the snapshot

Run the capture while the archive node is up. Capture into an empty directory: an older capture has no contract indexes, and the wallet needs them.

1. Create the empty directory.

   ```sh
   mkdir -p "$SNAPSHOT_DIR" && [ -z "$(ls -A "$SNAPSHOT_DIR")" ] && echo empty
   ```

2. Run the capture. The container reads `AZTEC_NODE_URL` and `L1_RPC_URL` and writes to `/data`.

   ```sh
   docker run --rm -v "$SNAPSHOT_DIR":/data -e AZTEC_NODE_URL -e L1_RPC_URL "$IMAGE" capture
   ```

   The equivalent command without Docker, from the service README:

   ```sh
   snapshot-service capture --node-url "$AZTEC_NODE_URL" --l1-rpc "$L1_RPC_URL" --data-dir "$SNAPSHOT_DIR"
   ```

3. Record the last log line: `Snapshot pinned at block <n>, checkpoint <c>, aztec 5.2.0`.

The capture pins itself at the node's proven tip. `--pinned-block <n>` pins at another block. A pin at the freeze block makes the root comparison direct, and it leaves out L2 history after the freeze. If the capture stops, run the same command again. It continues from where it stopped. If the L1 log scan fails or stalls, add `--from-l1-block <n>` with an L1 block before the rollup's deployment. If the node still produces blocks, run the capture again after the last block. A rerun with a higher pin extends the capture, and the service refuses a lower pin.

A warning that `The L1 Outbox holds no root covering checkpoint <n>` means the freeze landed inside an epoch. The snapshot is sound. Withdrawals in those last checkpoints recover through the frozen-notes refund.

## Verify the snapshot

1. Run `verify`. It replays every block and exits 1 when the snapshot does not verify. It does not change the snapshot.

   ```sh
   mkdir -p "$SNAPSHOT_DIR.scratch"
   docker run --rm -v "$SNAPSHOT_DIR":/data -v "$SNAPSHOT_DIR.scratch":/scratch "$IMAGE" verify --scratch-dir /scratch
   ```

   Without `--scratch-dir`, `verify` builds its scratch trees beside the data directory. In the container that is the root file system, not the persistent disk.

2. Record the pinned archive root that `verify` logs.
3. Read the freeze state of each source portal from L1. `PORTAL` is one address from the table.

   ```sh
   cast call "$PORTAL" '$frozen()(bool)' --rpc-url "$L1_RPC_URL"
   cast call "$PORTAL" '$freezeCheckpointNumber()(uint256)' --rpc-url "$L1_RPC_URL"
   cast call "$PORTAL" '$freezeArchive()(bytes32)' --rpc-url "$L1_RPC_URL"
   ```

4. Compare the roots. A snapshot that verifies is self-consistent, and a fabricated chain also verifies. When the pinned checkpoint equals `$freezeCheckpointNumber`, the pinned archive root must equal `$freezeArchive`. When the pin is later than the freeze, compare the archive root at the freeze checkpoint instead. This runbook does not give a rehearsed command for that second case.
5. Serve the snapshot on a local port. The first serve builds the world-state trees with one pass over every block.

   ```sh
   docker run --rm -p 127.0.0.1:8081:8080 -v "$SNAPSHOT_DIR":/data "$IMAGE" serve
   ```

6. Probe the 26 methods that the service registers. A parameter error passes. `Method not found` fails. This loop was not run.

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

The pinned v5 wallet commit also calls `getL1Constants`, `getCheckpointNumber`, `getSyncedL1Timestamp`, `getProtocolContractAddresses` and `getChainId`. The snapshot does not serve them. Whether recovery reaches them is unknown until the [recovery check](#check-recovery-in-a-fresh-browser) passes.

## Host the snapshot

Hosting has no owner and no infrastructure yet. The [hosting proposal](#hosting-proposal) describes one way to run it. The wallet needs these properties from any host:

- The URL is HTTPS. The wallet page is HTTPS, so the browser blocks a plain HTTP endpoint.
- The browser can call it. The service answers every origin and holds no credentials.
- The served directory is the one that passed `verify`. Copy the directory as a whole, then run `verify` on the copy.
- The data directory is writable on the first serve, because that serve builds `world_state/` inside it.

Run the probe loop against the public URL after the host is up. Then check the preflight for the header that the wallet sends. The response must allow `x-api-key`. This command was not run.

```sh
curl -si -X OPTIONS https://<snapshot host>/ -H 'Origin: https://wallet.<zone>' \
  -H 'Access-Control-Request-Method: POST' -H 'Access-Control-Request-Headers: content-type,x-api-key' | grep -i '^access-control'
```

## Switch the URL and redeploy

Do one tier at a time, lowest first: playground or dev, staging, then prod. Complete the [recovery check](#check-recovery-in-a-fresh-browser) on a tier before the next tier.

1. Set the URL for the tier. `gh` prompts for the secret value.

   ```sh
   gh secret set WEB_WALLET_V5_ARCHIVE_NODE_URL --env <dev|staging|production> --repo aztec-labs-eng/obsidion-wallet
   ```

2. Decide the gateway key. If the snapshot host needs no key, the build still sends `WEB_WALLET_NODE_API_KEY` to it as `x-api-key`. If the host needs its own key, set `WEB_WALLET_V5_ARCHIVE_NODE_API_KEY` in the same environment.
3. Redeploy the web wallet for the tier. A manual prod run from `main` permits only the backend and web wallet layers.

   ```sh
   gh workflow run deploy-new-version.yml --ref main -f target=<dev|staging|prod> \
     -f infra=false -f contracts=false -f backend=false -f web_wallet=true
   ```

4. Release the desktop app. Push a `desktop-v<version>` tag: a version with a hyphen, such as `desktop-v1.2.0-rc1`, builds for `staging`, and a plain version builds for `prod`. The workflow runs only while the repository variable `WEB_WALLET_DESKTOP_RELEASE_ENABLED` is `true`, and it attaches the installers to a draft release. Publish the draft. A manual dispatch builds the installers and creates no release.

   ```sh
   git tag desktop-v<version> <commit on main> && git push origin desktop-v<version>
   ```

5. Set the preview variables so that PR previews stop dialing the archive node.

   ```sh
   gh variable set WEB_WALLET_PREVIEW_V5_ARCHIVE_NODE_URL --env Preview --body <staging snapshot URL>
   gh variable set WEB_WALLET_PREVIEW_V5_ARCHIVE_NODE_URL --env preview-prod --body <prod snapshot URL>
   ```

6. For playground, set the shared default `/obsidion/plyg/defaults/web-wallet/V5_ARCHIVE_NODE_URL` in SSM. A `defaults/v6/` entry and a deployment's `overrides/` entry each take precedence, so remove or update them. Then run `Deploy Playground` for each deployment with a v5 source. The workflow requires the deployment name, `oxide_manifest_url` and `oxide_portal`.
7. Confirm that the deployed wallet dials the new URL. Open the wallet in a browser, sign in to an account with v5 funds, and find a request to the snapshot host in the Network panel. The deploy asserts the baked v5 URL for playground targets only.

An installed desktop app and an open browser tab keep the old URL until they update. A user can set the snapshot URL under Settings → Advanced → Endpoints → Old network node URL. A user who saved an old-network node there keeps that node after the redeploy.

## Check recovery in a fresh browser

Run this check with the archive node unreachable from the browser. Before teardown, block the archive host in the browser's developer tools. The check needs two accounts that hold refundable v5 funds and v5 history on the tier: one for web and one for desktop. Reserve both before the web check. On `prod` those are real funds.

1. Open the tier's wallet in a new browser profile with no site data.
2. Open the Network panel and confirm that no request goes to the archive node host.
3. Sign in with the account's passkey.
4. Confirm the old balance. The upgrade dialog lists the funds that the v5 rollup holds for the account.
5. Confirm the history. Activity shows the account's v5 transfers, payment links, deposits and withdrawals.
6. Run one full refund into v6. Approve the upgrade and wait until the batch's deposit settles on v6.
7. Confirm that Home counts the refunded amount once and that Activity shows the upgrade row.
8. Record every `Method not found` from the console. Any one fails the check.
9. Repeat steps 3 to 8 in the desktop release for the tier, with a second account that holds refundable v5 funds and v5 history.

`Couldn't read v5` or `Couldn't check your old funds` fails the check. Set the secret back to the archive node URL and redeploy while the node is still up.

## Teardown gate

The node operators stop the v5 archive node only when every line holds for every tier with a frozen v5 source.

- The capture finished after the rollup's last block, and its pin is recorded.
- `verify` exited 0, and the archive root matches each source portal's `$freezeArchive` on L1.
- A second copy of the snapshot directory exists on another disk or bucket, and `verify` passed on it.
- The public URL answers all 26 methods.
- Web and previews are redeployed with the snapshot URL, and a desktop release with the snapshot URL is published.
- The fresh-browser recovery check passed on web and desktop with the archive node blocked.
- The wallet `v5-frozen` E2E passes in CI against a snapshot with the node stopped, history replay included. No CI job runs that test today: wallet PR #2714 adds it. Until it merges, this line cannot hold.
- The owner and lifetime of the snapshot endpoint are decided ([ZKM-2095](https://linear.app/aztec-labs/issue/ZKM-2095)).
- Every other consumer of the archive node has another source: `TESTNET_NODE_URL` in `packages/core/src/constants/index.ts`, `packages/contracts/test/artifacts/liveClassId.ts`, `packages/tooling/l2-contracts-deployer/scripts/refreshClaimFpcProfileEntry.ts` and the playground deploy inputs.

After teardown no one can capture again. Keep the snapshot directory, the image and the Oxide commit for as long as the refund window is open.

## Dependencies that the snapshot does not replace

A snapshot holds the L2 history of one rollup. A v5 refund still needs each service below, and any one of them down blocks every v5 refund.

- **L1 history over the whole v5 window.** The wallet finds deposits from the L1 `Sweep` and `Deposit` logs and reads `ResolverOperatorUpdated` entries from the source metadata registry. The wallet's L1 RPC must serve logs from the v5 deployment block to the tip. The snapshot holds no copy of the L1 operator registry.
- **The v5 enclave and its registered key.** The source deployment's enclave co-signs every frozen refund, and the portal accepts only a key registered in its `TEE_REGISTRY`.
- **The migration subsidy of each source.** The wallet sends a refund only when the subsidy pays its relayer.
- **The v5 source-generation bundle.** Each build downloads it from the `source-generations` release.
- **The retired v5 config profiles and artifact manifests.** The wallet follows `shared.previousGenerationProfile` to find each source.
- **A relayer on the destination rollup** for refunds that the user does not submit from an L1 wallet.

A snapshot also cannot accept transactions or run simulations, and it reports a transaction mined after its pin as dropped. Treat it as an RPC provider: it cannot forge a witness that L1 checks, and it can omit logs ([TA-1](../conventions/trust-assumptions.md#ta-1-l1-and-l2-endpoints-are-trusted)).

## Hosting proposal

**This section is a proposal. Nothing in it exists, and no one approved it.**

- **Process.** Run the service's own image, one container for each v5 rollup: `docker run -d --restart unless-stopped -p 8080:8080 -v <snapshot dir>:/data snapshot-service:1165561f serve`. The image listens on `0.0.0.0:8080` and reads `/data`. Keep the snapshot on a persistent local disk, because the stores are LMDB files and the first serve writes `world_state/` beside them.
- **Image.** No workflow publishes the image. Push the image built in [Prerequisites](#prerequisites) to a private registry under an immutable tag that names the Oxide commit.
- **URL.** Give each rollup a stable HTTPS name that does not name a host or a release, for example `v5-snapshot.<zone>` for mainnet and `v5-snapshot.staging.<zone>` for Sepolia. Terminate TLS in front of the container. A stable name lets the host move without a wallet redeploy or a desktop release.
- **Gateway key.** The service has no authentication and answers every origin, which suits a public read-only endpoint. Either leave it open or put it behind the node gateway that fronts the active node. Behind that gateway the wallet's existing `x-api-key` works. An open endpoint still receives the build's node key in each request, and the key is public in the bundle. Check that the front end allows the `x-api-key` request header in the CORS preflight.
- **Limits.** Put a request rate limit and a body size limit in front of the service. Two open Oxide findings affect a public endpoint: OX-1440 (the service parses the body of an unknown route before it answers 404) and OX-1361 (one request can rebuild whole withdrawal epochs). The server accepts bodies up to `50mb` by default.
- **Monitors.** Probe `aztec_getNodeInfo` and `aztec_getBlockNumber` from outside and alert when either fails or the block number differs from the recorded pin. Alert on the 5xx rate, container restarts and disk errors. Latency thresholds are unmeasured. Monitor the v5 enclave and the L1 RPC's log history with the same alert route, because a healthy snapshot does not make refunds work without them.
- **Recovery.** Keep a second verified copy of each snapshot directory. A lost directory cannot be captured again after teardown.
- **Owner: open.** [ZKM-2095](https://linear.app/aztec-labs/issue/ZKM-2095) asks who owns the v5 recovery services and how long they run. The snapshot endpoint joins that list. The service code and the v5 enclave are Oxide's. The URL setting, the redeploy and the user-facing failure copy are the wallet's. This proposal creates no cloud resources and waits for that decision.

## Measurements

Fill this table in during the rehearsal and each production capture. Every cell is unmeasured.

| Tier | Rollup version | Pinned block | Pinned archive root | Capture duration | Verify duration | First-serve duration | Directory size |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `staging` | unmeasured | unmeasured | unmeasured | unmeasured | unmeasured | unmeasured | unmeasured |
| `prod` | unmeasured | unmeasured | unmeasured | unmeasured | unmeasured | unmeasured | unmeasured |

---
title: v5 snapshot runbook
---

# v5 snapshot runbook

This runbook moves the wallet's reads of the frozen v5 rollup from the v5 archive node to Oxide's hosted snapshot service. Complete it on every tier before the node operators stop the archive node. Oxide captures, verifies and hosts the snapshot: see `infra/snapshot/README.md` in the Oxide repository. This runbook covers the wallet side.

## Where the wallet's v5 URL comes from

The wallet resolves the v5 node URL in this order (`mergeProfileConfig` in `packages/web-wallet/src/config/env.ts`):

1. The old-network node a user saved in Settings.
2. The `nodeUrl` of the `v5Snapshot` feature in the tier's features document.
3. The URL baked into the build, `VITE_V5_ARCHIVE_NODE_URL`.
4. The `nodeUrl` of each retired profile version.

The wallet sends a node key only to the baked URL, never to the `v5Snapshot` node. Each surface bakes its URL from one setting:

| Surface | Setting |
| --- | --- |
| `prod`, `staging`, `dev` | Secret `WEB_WALLET_V5_ARCHIVE_NODE_URL` in GitHub environment `production`, `staging` or `dev` |
| Desktop | Its target's `WEB_WALLET_V5_ARCHIVE_NODE_URL`, baked at release |
| PR previews | Variable `WEB_WALLET_PREVIEW_V5_ARCHIVE_NODE_URL` in `Preview` and `preview-prod` |
| Playground | SSM `/obsidion/plyg/defaults/web-wallet/V5_ARCHIVE_NODE_URL` and each deployment's `overrides/` ([inputs](../named-deployments.md#identity-and-inputs)) |

## Switch with the features document

Do one tier at a time: dev, then staging, then prod. Pass the [recovery check](#check-recovery) on a tier before the next one.

1. Add the feature to the tier's document, `packages/backend/config-service/features/<profileId>.json`. `dev` has no document, so create `dev-v6.json` from `staging-v6.json` with an empty `features` object first.

   ```json
   "v5Snapshot": { "nodeUrl": "https://<snapshot host>" }
   ```

2. Merge the change to `main`.
3. Publish from that commit with the tier's AWS credentials, dry run first:

   ```sh
   MANIFEST_AZTEC_VERSION=v6 packages/tooling/deployctl/bash/config_profile/publish_features.sh <dev|staging|prod> --dry-run
   MANIFEST_AZTEC_VERSION=v6 packages/tooling/deployctl/bash/config_profile/publish_features.sh <dev|staging|prod>
   ```

4. Reload the wallet and confirm in the Network panel that it calls the snapshot host, with no `x-api-key` header.

A wallet reads the document at boot, so open tabs and desktop apps switch at their next reload. A wallet that cannot fetch the document falls back to the URL baked into its build. So also point each baked URL at the snapshot before teardown, as below.

## Switch the baked URL

Record each value before you change it, for rollback.

1. Set the secret for the tier and redeploy the web wallet:

   ```sh
   gh secret set WEB_WALLET_V5_ARCHIVE_NODE_URL --env <dev|staging|production> --repo aztec-labs-eng/zkmoney
   gh workflow run deploy-new-version.yml --ref main -f target=<dev|staging|prod> \
     -f infra=false -f contracts=false -f backend=false -f web_wallet=true
   ```

2. Ensure the repository variable `WEB_WALLET_DESKTOP_RELEASE_ENABLED` is `true`. For production desktop, run **Release Prod** from `main` with `version: X.Y.Z` and `bootstrap: false`. Wait for **Deploy Production Release** and its desktop jobs to succeed, check the installers, then publish the draft GitHub release before teardown. For staging desktop, manually run **Release Web Wallet Desktop** from `main` with `target: staging` and use its installer artifacts; branch runs do not create a release.
3. Set `WEB_WALLET_PREVIEW_V5_ARCHIVE_NODE_URL` in `Preview` and `preview-prod`.
4. Set the playground SSM values, then run `Deploy Playground` with only the web wallet layer on.

## Check recovery

Block the archive node's host in the browser's developer tools. Use an account that holds refundable v5 funds and v5 history. On `prod` those are real funds.

1. Open the wallet in a new browser profile and sign in with the passkey.
2. Confirm that no request goes to the archive host.
3. Confirm the old balance in the upgrade dialog and the v5 history in Activity.
4. Run one full upgrade and confirm Home counts the funds once.
5. Check the console: any `Method not found` other than `getPredictedMinFees` fails the check.
6. Repeat on the tier's desktop release with a second account.

`Couldn't read v5` or `Couldn't check your old funds` fails the check. Roll back while the archive node is up: revert the features document and publish again, or restore the recorded values and redeploy.

## Teardown gate

The node operators stop the v5 archive node only when every line holds for every tier with a frozen v5 source:

- Oxide's snapshot passed `verify`, and its archive root at each portal's `$freezeCheckpointNumber` equals that portal's `$freezeArchive` on L1.
- The snapshot's public URL answers, and its block number equals the pinned block.
- Every surface reads the snapshot: the feature is published, and each baked URL points at it.
- The recovery check passed on web and desktop.
- The snapshot's recovery bundle is on IPFS: its CID and SHA-256 are published in the public docs, and several independent parties pin it. The bundle carries the chain data, the snapshot service source and image, and a script that checks the data against L1 and serves it.

## What the snapshot does not replace

A v5 refund also needs an L1 RPC with logs from the v5 deployment block onward, the v5 enclave and its key registered on each source portal, the migration subsidy of each source, the v5 source-generation bundle, and the retired v5 profiles. Any one of them down blocks v5 refunds.

---
title: zk.money Documentation Index
---

# zk.money documentation index

This index lists every document in `internal-docs/`. The product docs served at docs.zk.money are in [`packages/docs/content`](../packages/docs/content/). Package READMEs sit beside their code, and the infrastructure runbooks sit with the Terraform under [`iac/`](../iac/README.md). To run the local stack, use the [`run` skill](../.claude/skills/run/SKILL.md).

The copy of a document in this repository is authoritative. Some documents also live in the ZKPassport Notion hub "zk.money protocol docs". If you change one of them and have no Notion access, say in the PR that someone must sync the change to Notion.

## Architecture

- [`architecture/README.md`](architecture/README.md): the system overview. Start here.
- [`architecture/edge-and-network.md`](architecture/edge-and-network.md): public hostnames, the CloudFront, WAF and ALB request path, the svc proxy and the VPC.
- [`architecture/runtime-flows.md`](architecture/runtime-flows.md): sequence diagrams of the main runtime flows.
- [`architecture/delivery.md`](architecture/delivery.md): CI checks, deploys, backend rolls, releases and PR previews.

## Accounts

- [`account/README.md`](account/README.md): the `ObsidionAccountAlpha` account, its passkeys, entrypoints and authwits.
- [`account/secret-key.md`](account/secret-key.md): how the master secret key comes from a passkey's WebAuthn PRF.
- [`account/web-passkey-rps.md`](account/web-passkey-rps.md): the passkey RP of each browser and desktop build.
- [`account/l1-settled-depth.md`](account/l1-settled-depth.md): why a backup passkey add waits one L1 block, not finality.

## Deposits, withdrawals and savings

- [`bridge/withdrawals.md`](bridge/withdrawals.md): L2 to L1 withdrawals.
- [`bridge/savings-moves.md`](bridge/savings-moves.md): Savings moves between the DAI and sUSDS bridges, and their fees.

## Oxide periphery

- [`oxide-periphery/fpc-funding.md`](oxide-periphery/fpc-funding.md): FPC fee-juice funding.
- [`oxide-periphery/l1-user-account-management.md`](oxide-periphery/l1-user-account-management.md): the L1 name and account contracts.
- [`oxide-periphery/resolver-gateway.md`](oxide-periphery/resolver-gateway.md): the resolver gateway deployment.
- [`oxide-periphery/migration-tests.md`](oxide-periphery/migration-tests.md): the inter-rollup migration tests.
- [`oxide-periphery/nightly-dev.md`](oxide-periphery/nightly-dev.md): the scheduled deployments of the periphery and the wallet to dev and staging, and how they choose unit IDs.

## Paylinks and messaging

- [`paylink/paylinks.md`](paylink/paylinks.md): paylink lifecycle, encoding, claims and refunds.
- [`paylink/paylink-contracts.md`](paylink/paylink-contracts.md): the Noir escrow contracts.
- [`paylink/golden-ticket.md`](paylink/golden-ticket.md): the link that pays for its recipient's registration.
- [`messaging/requests.md`](messaging/requests.md): payment requests between accounts, incoming transfers and contact codes.

## Protocol migration

- [`state-migration/metadata-migration.md`](state-migration/metadata-migration.md): moving an account's record and funds to a new Oxide deployment.
- [`state-migration/v5-snapshot-runbook.md`](state-migration/v5-snapshot-runbook.md): moving the v5 reads to Oxide's snapshot service.

## Operations

- [`named-deployments.md`](named-deployments.md): the playground environment with several v6 wallet deployments.
- [`reorg-verification.md`](reorg-verification.md): forcing reorgs and checking how the wallet recovers.
- [`ci-metrics.md`](ci-metrics.md): the CI records sent to the shared Loki.
- [`analytics/dashboards.md`](analytics/dashboards.md): the usage-metrics dashboards, views and error reports.
- [`cloud-console-read-contract.md`](cloud-console-read-contract.md): the error-report read view and its contract.
- [`cloud-console-maintenance.md`](cloud-console-maintenance.md): the manual error-report purge and classification.
- [`web-wallet/custom-endpoints.md`](web-wallet/custom-endpoints.md): the node, L1 RPC and enclave URLs, and where each comes from.
- [`web-wallet/preview-config-editor.md`](web-wallet/preview-config-editor.md): the preview-only Settings editor.

## Mobile app

- [`mobile/README.md`](mobile/README.md): the mobile app: why the wallet runs as a page in a hidden web view, the page and the Expo app, the bridge between them, how the app proves, and how a release reaches the stores.
- [`mobile/android.md`](mobile/android.md): the Android app, where it differs from iOS, and what the test phone measured.
- [`mobile/native-prover.md`](mobile/native-prover.md): the app's native Chonk prover, its barretenberg pin, builds and parity tests.
- [`mobile/transfer-check.md`](mobile/transfer-check.md): the native background transfer-check crate, its Aztec 6 derivation exception, parity test, and removal condition.

## Security

- [`SECURITY.md`](../SECURITY.md): how to report a suspected security vulnerability privately.

## Conventions

- [`conventions/wallet-architecture.md`](conventions/wallet-architecture.md): the wallet architecture and coding guidelines.
- [`conventions/trust-assumptions.md`](conventions/trust-assumptions.md): what the wallet trusts rather than defends against.
- [`conventions/package-graph.md`](conventions/package-graph.md): the pnpm package graph and its checks.
- [`conventions/test-all.md`](conventions/test-all.md): the build and test approach, and how CI3 runs the tests.
- [`conventions/sequence-diagrams.md`](conventions/sequence-diagrams.md): rules for Mermaid sequence diagrams.
- [`conventions/oxide-deployer-copy.md`](conventions/oxide-deployer-copy.md): the Oxide code the wallet copies, and why.
- [`conventions/dependency-patches.md`](conventions/dependency-patches.md): every pnpm patch to a dependency.
- [`conventions/aztec-deploy-plan-patch.md`](conventions/aztec-deploy-plan-patch.md): the `planDeployment` patch to `@aztec-labs/aztec`.
- [`conventions/public-immutable-reads.md`](conventions/public-immutable-reads.md): why the sdk reads a `PublicImmutable` through the node.
- [`conventions/bb-ios-settings.md`](conventions/bb-ios-settings.md): the bb.js memory and SRS settings on an iPad.
- [`conventions/noir-nix-build.md`](conventions/noir-nix-build.md): compiling the Noir contracts with Nix.
- [`conventions/pinned-contracts.md`](conventions/pinned-contracts.md): the committed artifacts of each Noir package.
- [`conventions/design-core.md`](conventions/design-core.md): `@obsidion/design-core`, the design as data for every front, and how it relates to web-ds's own copy.

## Refactor

- [`proposals/web-wallet-refactor-preamble.md`](proposals/web-wallet-refactor-preamble.md): the process every refactor task follows.
- [`proposals/web-wallet-rewrite.md`](proposals/web-wallet-rewrite.md): the lessons, target architecture, review findings and debt that the preamble cites.
- [`proposals/onchain-payment-requests-tldr.md`](proposals/onchain-payment-requests-tldr.md): payment requests, split shares and replies as encrypted posts on the L2 `Noticeboard`, and the removal of XMTP. Draft, and the short version of [`proposals/onchain-payment-requests.md`](proposals/onchain-payment-requests.md).

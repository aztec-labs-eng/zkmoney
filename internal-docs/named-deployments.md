---
title: Playground deployments
---

# Playground deployments

Playground is an independent environment for multiple wallet deployments. `playground/migr-a` owns its wallet, backend workloads, databases, secrets, config profiles, contract deployment namespace, and recovery state. Deployments share playground's VPC, ALB, ECS cluster, ECR repositories, RDS server, and bastion. Playground never reads actual dev's foundation. Existing `dev`, `staging`, and `prod` targets retain their resource and secret namespaces.

This page describes the existing `legacy` path unless noted. Use the [playground periphery runbook](../iac/playground/README.md) for the bridge-based Prepare, relayer plan, and Wallet-only paths, and for the Sepolia cutover checklist. Those paths do not activate or migrate a bridge deployment.

Playground runs one account-service task at 0.5 vCPU / 1 GiB per deployment, with no OIDC cron, analytics API, WAF, dashboards, alarms, Container Insights, or RDS monitoring exports. The shared database is single-AZ `db.t4g.micro` with 20 GiB storage capped at 20 GiB; the bastion is `t4g.nano`. Basic service logs remain available. Wallet analytics, feedback, and error-report uploads are disabled. JWK refresh is manual when OAuth tests need it.

## Identity and inputs

Deployment names are lowercase slugs of 1–8 characters, beginning with a letter and ending with a letter or digit. Generated resource, profile, database, secret, and state prefixes use `plyg`; the environment name and logical target selector remain `playground`, while DNS uses `plyg.zk.money`. The deployment name determines every namespace. There is no checked-in deployment descriptor or registration step.

| Property | `playground/migr-a` |
| --- | --- |
| Wallet origin | `https://wallet.migr-a.plyg.zk.money` |
| Passkey RP | `migr-a.plyg.zk.money` |
| Resource prefix | `obsidion-plyg-migr-a` |
| Secrets and facts | `/obsidion/plyg/deployments/migr-a/` |
| Profiles | `https://cdn.migr-a.plyg.zk.money/profiles/<generation>/current.json` |
| Profile IDs | `plyg-migr-a-v5`, `plyg-migr-a-v6` |
| Terraform state key | `iac/envs/plyg/deployments/migr-a/terraform.tfstate` |
| Databases and login roles | `plyg_migr_a_account_service`, `plyg_migr_a_zkmoney_api`, and `plyg_migr_a_resolver_service` when resolver infrastructure is enabled |

The `legacy` operation in `Deploy Playground` (`deploy-plyg.yml`) takes the deployment name, Oxide manifest URL, Portal, and manifest Aztec version (`v6`). The selected source branch must match the generation input. The optional `node_url` overrides the configured playground node default. `PLYG_V6_NODE_URL` remains a fallback when SSM does not supply one. Preparation resolves the node once and passes that URL to contract deployment, profile publication, and the wallet build. Backend services read it from their selected config profile version. Set either the override or the shared default; an unresolved node stops preparation before infrastructure or contract deployment.

The optional `v5_archive_node_url` input overrides the configured playground archive default. `PLYG_V5_ARCHIVE_NODE_URL` remains a fallback when SSM does not supply one. Wallet builds require a resolved archive URL for historical v5 reads. On workstation commands use `V5_ARCHIVE_NODE_URL` as an override or `PLYG_V5_ARCHIVE_NODE_URL` as a fallback. The URL names a v5 archive node or a v5 snapshot service. Either must serve the source rollup and the historical world state that frozen refunds read. Configure `web-wallet/V5_ARCHIVE_NODE_API_KEY` in shared SSM defaults when it needs a different gateway key; otherwise the source client retains the active node's key. V6 discovers deposit routes from Oxide's forwarding table and Savings from its Sky feature; it takes no separate sUSDS Portal input.

For legacy deployments, the Oxide app manifest remains the authority for its Registry, rollup, bridges, and other contract bindings. Operators select a composition through its URL and Portal; there is no separate NameRegistry input or uniqueness rule. An AWS environment does not isolate on-chain state. Provision independent upstream components through Oxide when a test changes shared state, especially before freezing a Portal used by another deployment. Wallet-owned deployment salts include the deployment name; legacy ClaimFPC follows the upstream manifest's pinned configuration and counterfactual address. The bridge path uses an [approved bridge source](../targets/README.md#playground-bridge-sources) and plans a scoped periphery, including its own NameRegistry and ClaimFPC, without changing the upstream release.

ALB priorities are derived from the deployment name. A hash collision is reported by AWS during apply; use another deployment name. Operators coordinate deployments and retain the identity they created. Playground pairs the existing wallet and account-service test registration modes, without campaign admission. Its wallets include the Settings config editor (`VITE_CONFIG_EDITOR=true`; see [the preview config editor](web-wallet/preview-config-editor.md)). External OAuth providers still need the new wallet origin configured.

## Bootstrap playground

Use Node 24, pnpm 9.14.4, Terraform 1.10 or newer, AWS CLI, and the normal contract toolchains. Playground uses the existing dev AWS account (`537528034684`) and Terraform state bucket (`zkmoney-tfstate-dev`), with independent state keys and foundation resources. Account permissions and quotas remain shared.

1. Use the existing dev AWS account and state bucket; do not apply the actual dev application root for playground bring-up.
2. Apply `iac/accounts/dev` from a workstation using `AWS_PROFILE=zkmoney-dev`. Its existing state is `zkmoney-tfstate-dev` / `iac/envs/dev/accounts/terraform.tfstate`. The root owns the `plyg.zk.money` zone and playground deployment role alongside the dev account setup, reusing its GitHub OIDC provider.
3. Delegate `plyg.zk.money` to the `plyg_name_servers` output through the usual DNS administration process.
4. Create GitHub environment `playground` for the v5 and v6 source branches. Set secret `AWS_DEPLOY_ROLE_PLYG` from the account root's `playground_role_arn` output. Configure shared credentials and settings in SSM as described in [Secrets](../iac/secrets/README.md#playground-deployments). The existing `PLYG_V6_NODE_URL` and `PLYG_V5_ARCHIVE_NODE_URL` variables remain optional endpoint defaults. Optional account/state overrides are `PLYG_AWS_ACCOUNT_ID`, `PLYG_AWS_REGION`, and `PLYG_STATE_BUCKET` for workstation commands; workflows use the account and state-bucket variables in this environment. Deployment domains and profiles are derived from the deployment name; the workflow supplies the protocol selection and optional node override.
5. Run `Deploy Playground Shared` (`deploy-plyg-shared.yml`), review its plan, and dispatch with `plan_only=false` to apply. Its state is `iac/envs/plyg/foundation/terraform.tfstate`. It publishes non-secret outputs under `/obsidion/plyg/facts/foundation`.

The `iac/playground/shared` root directly owns the shared resources. Each deployment's `iac/playground/app` state consumes those outputs and owns its application resources. The dev application does not need to be deployed for playground to work. Shared module address changes use explicit `moved` blocks, so normal plans for existing tiers preserve their AWS identities.

## Deploy a legacy playground

Populate playground's shared defaults once as described in [Secrets](../iac/secrets/README.md#playground-deployments). Dispatch `Deploy Playground` with `operation=legacy`, the deployment name and protocol selection. A fresh legacy deployment creates the app infrastructure and databases, deploys contracts, publishes the profile, and builds the backend and wallet. For existing deployments, select only the infra, backend, or web layers you need. Keep the existing profile and bindings: contract redeploy is blocked without independent binding proof. The wallet bakes the published profile version while its runtime URL follows `current.json`.

To prepare a deployment without deploying application code:

```sh
AWS_PROFILE=zkmoney-dev pnpm deployctl infra deploy --target playground/migr-a
```

Subsequent deployments refresh shared defaults, preserve explicit overrides and saved generated values, and retain database and contract recovery state. Database setup runs through the shared bastion. The shared funding key must already be funded. GitHub serializes playground deployments; coordinate workstation runs with that queue. Partial deployments retain their selected phases and require any skipped prerequisites to exist. Backend images remain immutable source-commit tags in playground's shared ECR repository; runtime profiles and secrets distinguish deployments.

Workstation commands use the same scripts. Export `MANIFEST_AZTEC_VERSION=v6`, `OXIDE_MANIFEST_URL`, and `OXIDE_PORTAL` with `AWS_PROFILE=zkmoney-dev`. Set `PLYG_V6_NODE_URL` as the shared node default or `NODE_URL` as an override; workstation commands do not fetch GitHub environment variables. `pnpm deployctl resolve --target playground/migr-a` prints the derived identity. Use the normal root builds and `pnpm deployctl web prepare --target playground/migr-a` before a workstation wallet publish.

Set the playground GitHub environment secret `WEB_WALLET_L1_RPC_URL` to a browser-safe L1 RPC that allows the wallet origin. Workstation builds accept `VITE_L1_RPC_URL` or `WEB_WALLET_L1_RPC_URL`, in that order; without either, they use the target's public RPC fallback. The build and bundle assertion resolve the same browser endpoint. The backend's `common/L1_RPC_URL` stays independent and is never used as a browser fallback.

## Legacy same-origin migration rehearsal

The same-origin v5-to-v6 rehearsal is blocked until there is a verified migration path. The legacy contract guard checks for profile and recovery records across all generations of a deployment. A v5 record blocks a v6 contract deploy under the same name, even if no v6 profile exists. Do not start a new v5 deployment to rehearse this sequence. The bridge path's `migrate` and `recreate` operations are also disabled.

Keep both generations' existing profiles, artifacts, and recovery records. Leave the active bindings in place. Do not delete records or use lower-level deployment commands to bypass the guard. The pinned v5 bundle supports frozen v5 reads; it does not make migration available.

## Operator responsibility and verification

Existing Terraform state locks, workflow concurrency, profile promotion checks, and contract bridge-claim resume handling remain. Legacy wallet contract recovery files live at `.deploy-state/plyg-<deployment>/<generation>/<portal>/<network>/`; S3 recovery keys use the same suffix. Failed deployments still upload their resume files. The bridge dry-plan backend and private catalog have their own scoped records; neither can authorize a protected owner apply. Coordinate workstation operations with `deploy-plyg`, retain recovery state, and use the [disablement and rollback steps](../iac/playground/README.md#disable-and-roll-back) rather than deleting records to retry.

Offline tests do not prove a wallet migration or bridge cutover. Keep migration out of acceptance until a verified path exists. For the bridge path, review live Terraform plans and record live evidence in a separate protected Sepolia rehearsal once the [cutover gates](../iac/playground/README.md#cutover-gates-and-sepolia-acceptance) are met.

---
title: Playground deployments
---

# Playground deployments

Playground is an independent environment for multiple wallet deployments. `playground/migr-a` owns its wallet, backend workloads, databases, secrets, config profiles, contract deployment namespace, and recovery state. Deployments share playground's VPC, ALB, ECS cluster, ECR repositories, RDS server, and bastion. Playground never reads actual dev's foundation. Existing `dev`, `staging`, and `prod` targets retain their resource and secret namespaces.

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
| Databases and login roles | `plyg_migr_a_account_service`, `plyg_migr_a_zkmoney_api` |

`Deploy Playground` (`deploy-plyg.yml`) takes the deployment name, Oxide manifest URL, Portal, and manifest Aztec version (`v6`). The selected source branch must match the generation input. The optional `node_url` overrides the configured playground node default. `PLYG_V6_NODE_URL` remains a fallback when SSM does not supply one. Preparation resolves the node once and passes that URL to contract deployment, profile publication, and the wallet build. Backend services read it from their selected config profile version. Set either the override or the shared default; an unresolved node stops preparation before infrastructure or contract deployment.

The optional `v5_archive_node_url` input overrides the configured playground archive default. `PLYG_V5_ARCHIVE_NODE_URL` remains a fallback when SSM does not supply one. Wallet builds require a resolved archive URL for historical v5 reads. On workstation commands use `V5_ARCHIVE_NODE_URL` as an override or `PLYG_V5_ARCHIVE_NODE_URL` as a fallback. The URL names a v5 archive node or a v5 snapshot service. Either must serve the source rollup and the historical world state that frozen refunds read. Configure `web-wallet/V5_ARCHIVE_NODE_API_KEY` in shared SSM defaults when it needs a different gateway key; otherwise the source client retains the active node's key. V6 discovers deposit routes from Oxide's forwarding table and Savings from its Sky feature; it takes no separate sUSDS Portal input.

The Oxide manifest remains the authority for its registry, rollup, bridges, and other contract bindings. Operators select a suitable composition through its URL and Portal; there is no separate NameRegistry input or uniqueness rule. An AWS environment does not isolate on-chain state. Provision independent upstream components through Oxide when a test changes their shared state, especially before freezing a source Portal used by another deployment. Wallet-owned deployment salts include the deployment name; ClaimFPC still follows the upstream manifest's pinned configuration and counterfactual address.

ALB priorities are derived from the deployment name. A hash collision is reported by AWS during apply; use another deployment name. Operators coordinate deployments and retain the identity they created. Playground pairs the existing wallet and account-service test registration modes, without campaign admission. Its wallets include the Settings config editor (`VITE_CONFIG_EDITOR=true`; see [the preview config editor](web-wallet/preview-config-editor.md)). External OAuth providers still need the new wallet origin configured.

## Bootstrap playground

Use Node 24, pnpm 9.14.4, Terraform 1.10 or newer, AWS CLI, and the normal contract toolchains. Playground uses the existing dev AWS account (`537528034684`) and Terraform state bucket (`zkmoney-tfstate-dev`), with independent state keys and foundation resources. Account permissions and quotas remain shared.

1. Use the existing dev AWS account and state bucket; do not apply the actual dev application root for playground bring-up.
2. Apply `iac/accounts/dev` from a workstation using `AWS_PROFILE=zkmoney-dev`. Its existing state is `zkmoney-tfstate-dev` / `iac/envs/dev/accounts/terraform.tfstate`. The root owns the `plyg.zk.money` zone and playground deployment role alongside the dev account setup, reusing its GitHub OIDC provider.
3. Delegate `plyg.zk.money` to the `plyg_name_servers` output through the usual DNS administration process.
4. Create GitHub environment `playground` for the v5 and v6 source branches. Set secret `AWS_DEPLOY_ROLE_PLYG` from the account root's `playground_role_arn` output. Configure shared credentials and settings in SSM as described in [Secrets](../iac/secrets/README.md#playground-deployments). The existing `PLYG_V6_NODE_URL` and `PLYG_V5_ARCHIVE_NODE_URL` variables remain optional endpoint defaults. Optional account/state overrides are `PLYG_AWS_ACCOUNT_ID`, `PLYG_AWS_REGION`, and `PLYG_STATE_BUCKET` for workstation commands; workflows use the account and state-bucket variables in this environment. Deployment domains and profiles are derived from the deployment name; the workflow supplies the protocol selection and optional node override.
5. Run `Deploy Playground Shared` (`deploy-plyg-shared.yml`), review its plan, and dispatch with `plan_only=false` to apply. Its state is `iac/envs/plyg/foundation/terraform.tfstate`. It publishes non-secret outputs under `/obsidion/plyg/facts/foundation`.

The `iac/playground/shared` root directly owns the shared resources. Each deployment's `iac/playground/app` state consumes those outputs and owns its application resources. The dev application does not need to be deployed for playground to work. Shared module address changes use explicit `moved` blocks, so normal plans for existing tiers preserve their AWS identities.

## Deploy a deployment

Populate playground's shared defaults once as described in [Secrets](../iac/secrets/README.md#playground-deployments). Dispatch `Deploy Playground` with the deployment name and protocol selection. A full deployment resolves secrets, creates missing application infrastructure and its database, deploys contracts, publishes the profile, and builds and deploys the backend and wallet. First infrastructure and generation setup are detected automatically. The wallet bakes the version published by this run while its runtime URL follows `current.json`.

To prepare a deployment without deploying application code:

```sh
AWS_PROFILE=zkmoney-dev pnpm deployctl infra deploy --target playground/migr-a
```

Subsequent deployments refresh shared defaults, preserve explicit overrides and saved generated values, and retain database and contract recovery state. Database setup runs through the shared bastion. The shared funding key must already be funded. GitHub serializes playground deployments; coordinate workstation runs with that queue. Partial deployments retain their selected phases and require any skipped prerequisites to exist. Backend images remain immutable source-commit tags in playground's shared ECR repository; runtime profiles and secrets distinguish deployments.

Workstation commands use the same scripts. Export `MANIFEST_AZTEC_VERSION=v6`, `OXIDE_MANIFEST_URL`, and `OXIDE_PORTAL` with `AWS_PROFILE=zkmoney-dev`. Set `PLYG_V6_NODE_URL` as the shared node default or `NODE_URL` as an override; workstation commands do not fetch GitHub environment variables. `pnpm deployctl resolve --target playground/migr-a` prints the derived identity. Use the normal root builds and `pnpm deployctl web prepare --target playground/migr-a` before a workstation wallet publish.

Set the playground GitHub environment secret `WEB_WALLET_L1_RPC_URL` to a browser-safe L1 RPC that allows the wallet origin. Workstation builds accept `VITE_L1_RPC_URL` or `WEB_WALLET_L1_RPC_URL`, in that order; without either, they use the target's public RPC fallback. The build and bundle assertion resolve the same browser endpoint. The backend's `common/L1_RPC_URL` stays independent and is never used as a browser fallback.

## Card sandbox

A playground wallet can show the Card section against deployed card services. Dispatch `Deploy Playground` with `card_enabled`, `card_mode` and `card_api_url`. `card_mode` is `sandbox` (a card sandbox, which names the caller by the sandbox header and trusts it) or `dev-services` (the real dev services of the card repo, with a session of the account's card auth key and the dev stand-in of the KYC verifier). `card_api_url` is the origin of the sandbox's API or of the dev services' user proxy. `card_control_url` names the origin of the control routes the Card screen's sandbox tools call: the sandbox's, or the provider simulator's for `dev-services`, which asks for HTTP Basic; the person types its user and password in the tools, and no build carries them. A `dev-services` vault setup also reads the services' public L2 values (`GET /sandbox/l2`) there. `card_registry` and `card_service_account` are the Aztec addresses each card vault needs; without both, vault calls are refused. The build bakes them as `VITE_CARD_ENABLED`, `VITE_CARD_MODE`, `VITE_CARD_API_URL`, `VITE_CARD_CONTROL_URL`, `VITE_CARD_REGISTRY` and `VITE_CARD_SERVICE_ACCOUNT`; a web-wallet-only run changes them. The wallet calls the services across origins, so they must allow the deployment's wallet origin. For `dev-services` the playground must also run on the Oxide manifest and portal of the card services' Vault Manager, or a vault setup refuses: the vault's token must be the pool token the Vault Manager serves. No other target reads these inputs, and a mainnet build refuses `VITE_CARD_MODE`.

## Same-origin migration

Deploy and fund a v5 wallet from a v5 source commit. Then deploy v6 with the same deployment name, its v6 Oxide selection, active node, and v5 archive endpoint. The origin, passkey RP, backend data, generated secrets, and infrastructure state remain the same. Generation-specific config profiles and contract recovery state stay separate. The first v6 profile captures an immutable reference to that deployment's promoted v5 profile when present; a fresh deployment starts without a predecessor. Later publishes retain the captured reference.

Reload without clearing browser storage or passkeys. Exercise DAI and Savings migration and interrupted/reloaded recovery; leave another deployment on v5 as a control. Retain the v5 profiles, artifacts, and recovery files. The v6 build ships the existing pinned v5 source-generation bundle and refund circuits. A successful deployment does not establish that a funded browser migration passed.

## Operator responsibility and verification

There are no additional S3 leases, pending-binding gates, composite release records, or bundle composition hashes. Existing Terraform state locks, workflow concurrency, profile promotion checks, and contract bridge-claim resume handling remain. Contract recovery files live at `.deploy-state/plyg-<deployment>/<generation>/<portal>/<network>/`; S3 recovery keys use the same suffix. They are scoped by deployment, generation, selected Portal, and network. Failed deployments still upload their resume files. Coordinate workstation operations; never delete funding state merely to retry a deploy, and settle pending work before changing protocol bindings.

`pnpm --filter @obsidion/deployctl test` exercises build-input propagation and database bootstrap side effects. The deployer suite checks that deployments do not adopt another deployment's recovery files. Infrastructure uses the normal Terraform format, validation, and plan checks. Review live Terraform plans and run the funded migration rehearsal before relying on a deployment for tests.

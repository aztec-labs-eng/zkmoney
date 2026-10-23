---
title: Playground deployments and same-origin migration
---

# Playground deployments and same-origin migration

Playground is an independent environment for multiple wallet deployments. `playground/migr-a` owns its wallet, backend workloads, databases, secrets, config profiles, contract deployment namespace, and recovery state. Deployments share playground's VPC, ALB, ECS cluster, ECR repositories, RDS server, and bastion. Playground never reads actual dev's foundation. Existing `dev`, `staging`, and `prod` targets retain their deployment behavior.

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

`Deploy Playground` (`deploy-plyg.yml`) takes the deployment name, Oxide manifest URL, Portal, manifest Aztec version (`v5` or `v6`), and active Aztec node URL. On v6 it also takes a **v5 archive node URL**: the active v6 node and historical v5 node are separate endpoints. The archive must serve the source rollup and retain the historical world state needed to prove frozen refunds. The selected source branch must match the generation input.

The Oxide manifest remains the authority for its registry, rollup, bridges, and other contract bindings. Operators select a suitable composition through its URL and Portal; there is no separate NameRegistry input or uniqueness rule. An AWS environment does not isolate on-chain state. Provision independent upstream components through Oxide when a test changes their shared state, especially before freezing a source Portal used by another deployment. Wallet-owned deployment salts include the deployment name; ClaimFPC still follows the upstream manifest's pinned configuration and counterfactual address.

ALB priorities are derived from the deployment name. A hash collision is reported by AWS during apply; use another deployment name. Operators coordinate deployments and retain the identity they created. Playground pairs the existing wallet and account-service test registration modes, without campaign admission. Its wallets include the Settings config editor (`VITE_CONFIG_EDITOR=true`; see [the preview config editor](web-wallet/preview-config-editor.md)). External OAuth providers still need the new wallet origin configured.

## Bootstrap playground

Use Node 24, pnpm 9.14.4, Terraform 1.10 or newer, AWS CLI, and the normal contract toolchains. Playground uses the existing dev AWS account (`537528034684`) and Terraform state bucket (`zkmoney-tfstate-dev`), with independent state keys and foundation resources. Account permissions and quotas remain shared.

1. Use the existing dev AWS account and state bucket; do not apply the actual dev application root for playground bring-up.
2. Apply `iac/accounts/dev` from a workstation using `AWS_PROFILE=zkmoney-dev`. Its existing state is `zkmoney-tfstate-dev` / `iac/envs/dev/accounts/terraform.tfstate`. The root owns the `plyg.zk.money` zone and playground deployment role alongside the dev account setup, reusing its GitHub OIDC provider.
3. Delegate `plyg.zk.money` to the `plyg_name_servers` output through the usual DNS administration process.
4. Create GitHub environment `playground`, allowing the v5 and v6 deployment branches. Set secret `AWS_DEPLOY_ROLE_PLYG` from the account root's `plyg_deploy_role_arn` output. Optional account/state overrides are `PLYG_AWS_ACCOUNT_ID`, `PLYG_AWS_REGION`, and `PLYG_STATE_BUCKET` for workstation commands; workflows use the account and state-bucket variables in this environment. Configure the ordinary shared build settings, including `WEB_WALLET_L1_RPC_URL`, optional node API credentials, Google client ID, and screening settings. Deployment domains, profiles, generation, and node selections are supplied by the workflow or derived from the deployment name.
5. Run `Deploy Playground Shared` (`deploy-plyg-shared.yml`), review its plan, and dispatch with `plan_only=false` to apply. Its state is `iac/envs/plyg/foundation/terraform.tfstate`. It publishes non-secret outputs under `/obsidion/plyg/facts/foundation`.

The `iac/playground/shared` root directly owns the shared resources. Each deployment's `iac/playground/app` state consumes those outputs and owns its application resources. The dev application does not need to be deployed for playground to work. Shared module address changes use explicit `moved` blocks, so normal plans for existing tiers preserve their AWS identities.

## Deploy a deployment

Seed independent deployment secrets using the existing dev secret surface:

```sh
AWS_PROFILE=zkmoney-dev iac/scripts/seed-secrets.sh playground/migr-a
```

Dispatch `Deploy Playground` from the v5 source branch with your deployment and protocol inputs. For its first infrastructure apply, select infra only and `bootstrap_infra=true`. Then run `iac/scripts/rds-bootstrap.sh` on playground's bastion with `TIER=playground`, `TARGET_DEPLOYMENT=migr-a`, `AWS_REGION=eu-west-2`, and the RDS endpoint, port, and master-secret ARN from the deployment root's outputs. This creates independent databases and roles and writes their own DATABASE_URL parameters. Fund and authorize this deployment's deploy credentials through the usual procedure.

Deploy infra, contracts, and backend with `bootstrap_generation=true`, initially leaving web off so the first profile exists before the wallet build. Then deploy the wallet. Subsequent normal deployments use the existing phase graph and profile promotion. Backend images remain immutable source-commit tags in playground's shared ECR repository; runtime profiles and secrets distinguish deployments.

Workstation commands use the same scripts. Export `MANIFEST_AZTEC_VERSION`, `NODE_URL`, `OXIDE_MANIFEST_URL`, and `OXIDE_PORTAL` with `AWS_PROFILE=zkmoney-dev`. On v6 also export `V5_ARCHIVE_NODE_URL`. `pnpm deployctl target resolve --target playground/migr-a` prints the derived identity. Use the normal root builds and `.github/scripts/build-target-wallet.sh playground/migr-a` before a workstation wallet publish.

## Rehearse v5 to v6

Create and fund A's v5 account at its deployment origin. Keep the browser profile and passkey. Deploy A again from the v6 companion branch with the same deployment name, v6 manifest selection and node, and the source rollup's v5 archive URL. Keep its secrets and backend data. The v6 publisher retains A's immutable v5 profile reference through the existing generation lineage mechanism; subsequent v6 deployments retain that ancestor. The archive override changes the source read endpoint without rewriting the historical profile. Keep the published v5 artifacts and recovery files.

The v6 branch includes Cheetah's archive-node runtime and source-generation bundle changes. The shared deployment layer does not implement migration proofs. Configure the archive node's API key separately when it differs from the active node's key; see the companion branch's workflow configuration.

Reload the same origin without clearing localStorage, IndexedDB, OPFS, or passkeys. Exercise migration and interrupted/reloaded recovery. Leave B on v5 as a control. A deployment passing does not establish that a funded browser migration passed.

## Operator responsibility and verification

There are no additional S3 leases, pending-binding gates, composite release records, or bundle composition hashes. Existing Terraform state locks, workflow concurrency, profile promotion checks, and contract bridge-claim resume handling remain. Contract recovery files live at `.deploy-state/plyg-<deployment>/<generation>/<portal>/<network>/`; S3 recovery keys use the same suffix. They are scoped by deployment, generation, selected Portal, and network. Failed deployments still upload their resume files. Coordinate workstation operations; never delete funding state merely to retry a deploy, and settle pending work before changing protocol bindings.

`pnpm --filter @obsidion/deployctl test` exercises build-input propagation and database bootstrap side effects. The deployer suite checks that deployments do not adopt another deployment's recovery files. Infrastructure uses the normal Terraform format, validation, and plan checks. Review live Terraform plans and run the funded migration rehearsal before relying on a deployment for tests.

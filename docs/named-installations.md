---
title: Playground installations and same-origin migration
---

# Playground installations and same-origin migration

Playground is an independent environment for multiple wallet installations. `playground/migration-a` owns its wallet, backend workloads, databases, secrets, config profiles, contract deployment namespace, and recovery state. Installations share playground's VPC, ALB, ECS cluster, ECR repositories, RDS server, and bastion. Playground never reads actual dev's foundation. Existing `dev`, `staging`, and `prod` targets retain their deployment behavior.

## Identity and inputs

The installation name determines every namespace. There is no checked-in installation descriptor or registration step.

| Property | `playground/migration-a` |
| --- | --- |
| Wallet origin | `https://wallet.migration-a.playground.zk.money` |
| Passkey RP | `migration-a.playground.zk.money` |
| Resource prefix | `obsidion-playground-migration-a` |
| Secrets and facts | `/obsidion/playground/deployments/migration-a/` |
| Profiles | `https://cdn.migration-a.playground.zk.money/profiles/<generation>/current.json` |
| Profile IDs | `playground-migration-a-v5`, `playground-migration-a-v6` |
| Terraform state key | `iac/envs/playground/deployments/migration-a/terraform.tfstate` |
| Databases and login roles | `playground_migration_a_account_service`, `playground_migration_a_zkmoney_api` |

`Deploy Playground` takes the installation name, Oxide manifest URL, Portal, manifest Aztec version (`v5` or `v6`), and active Aztec node URL. On v6 it also takes a **v5 archive node URL**: the active v6 node and historical v5 node are separate endpoints. The archive must serve the source rollup and retain the historical world state needed to prove frozen refunds. The selected source branch must match the generation input.

The Oxide manifest remains the authority for its registry, rollup, bridges, and other contract bindings. Operators select a suitable composition through its URL and Portal; there is no separate NameRegistry input or uniqueness rule. An AWS environment does not isolate on-chain state. Provision independent upstream components through Oxide when a test changes their shared state, especially before freezing a source Portal used by another deployment. Wallet-owned deployment salts include the installation name; ClaimFPC still follows the upstream manifest's pinned configuration and counterfactual address.

ALB priorities are derived from the installation name. A hash collision is reported by AWS during apply; use another installation name. Operators coordinate deployments and retain the identity they created. Playground pairs the existing wallet and account-service test registration modes, without campaign admission. External OAuth providers still need the new wallet origin configured.

## Bootstrap playground

Use Node 24, pnpm 9.14.4, Terraform 1.10 or newer, AWS CLI, and the normal contract toolchains. Select the playground AWS account explicitly. A dedicated account provides an account boundary; using the existing dev account still creates an independent playground foundation but shares account permissions and quotas.

1. Bootstrap a Terraform state bucket with `iac/scripts/bootstrap-tfstate.sh <bucket> eu-west-2 --account <account-id>`.
2. Apply `iac/accounts/playground` from a workstation with `TF_VAR_aws_account_id=<account-id>`. Initialize its backend with the bucket and key `iac/envs/playground/accounts/terraform.tfstate`. In an account that already has GitHub OIDC, set `TF_VAR_existing_oidc_provider_arn` to that provider's ARN. The account root creates the playground zone and deployment role; it does not create an AWS account.
3. Delegate `playground.zk.money` to the resulting name servers through the usual DNS administration process.
4. Create GitHub environment `playground`, allowing the v5 and v6 deployment branches. Set variables `PLAYGROUND_AWS_ACCOUNT_ID` and `PLAYGROUND_STATE_BUCKET`, and secret `AWS_DEPLOY_ROLE_PLAYGROUND` from the account root's role output. Configure the ordinary shared build settings, including `WEB_WALLET_L1_RPC_URL`, optional node API credentials, Google client ID, and screening settings. Installation domains, profiles, generation, and node selections are supplied by the workflow or derived from the installation name.
5. Run `Deploy Playground Foundation`, review its plan, and dispatch with `plan_only=false` to apply. Its state is `iac/envs/playground/foundation/terraform.tfstate`. It publishes non-secret outputs under `/obsidion/playground/facts/foundation`.

The foundation root directly owns the shared resources. Each installation's `iac/playground-app` state consumes those outputs and owns its application resources. Default dev requires no bootstrap or foundation publication for playground to work. Shared module address changes use explicit `moved` blocks, so normal plans for existing tiers preserve their AWS identities.

## Deploy an installation

Seed independent installation secrets using the existing dev secret surface:

```sh
export PLAYGROUND_AWS_ACCOUNT_ID=<account-id>
export PLAYGROUND_STATE_BUCKET=<state-bucket>
AWS_PROFILE=zkmoney-playground iac/scripts/seed-secrets.sh playground/migration-a
```

Dispatch `Deploy Playground` from the v5 source branch with your installation and protocol inputs. For its first infrastructure apply, select infra only and `bootstrap_infra=true`. Then run `iac/scripts/rds-bootstrap.sh` on playground's bastion with `TIER=playground`, `TARGET_INSTALLATION=migration-a`, `AWS_REGION=eu-west-2`, and the RDS endpoint, port, and master-secret ARN from the installation root's outputs. This creates independent databases and roles and writes their own DATABASE_URL parameters. Fund and authorize this installation's deploy credentials through the usual procedure.

Deploy infra, contracts, and backend with `bootstrap_generation=true`, initially leaving web off so the first profile exists before the wallet build. Then deploy the wallet. Subsequent normal deployments use the existing phase graph and profile promotion. Backend images remain immutable source-commit tags in playground's shared ECR repository; runtime profiles and secrets distinguish installations.

Workstation commands use the same scripts. Export `MANIFEST_AZTEC_VERSION`, `NODE_URL`, `OXIDE_MANIFEST_URL`, and `OXIDE_PORTAL` alongside the playground account settings. On v6 also export `V5_ARCHIVE_NODE_URL`. `scripts/deployctl target resolve --target playground/migration-a` prints the derived identity. Use the normal root builds and `.github/scripts/build-target-wallet.sh playground/migration-a` before a workstation wallet publish.

## Rehearse v5 to v6

Create and fund A's v5 account at its installation origin. Keep the browser profile and passkey. Deploy A again from the v6 companion branch with the same installation name, v6 manifest selection and node, and the source rollup's v5 archive URL. Keep its secrets and backend data. The v6 publisher retains A's immutable v5 profile reference through the existing generation lineage mechanism; subsequent v6 deployments retain that ancestor. The archive override changes the source read endpoint without rewriting the historical profile. Keep the published v5 artifacts and recovery files.

The v6 branch includes Cheetah's archive-node runtime and source-generation bundle changes. The shared deployment layer does not implement migration proofs. Configure the archive node's API key separately when it differs from the active node's key; see the companion branch's workflow configuration.

Reload the same origin without clearing localStorage, IndexedDB, OPFS, or passkeys. Exercise migration and interrupted/reloaded recovery. Leave B on v5 as a control. A deployment passing does not establish that a funded browser migration passed.

## Operator responsibility and verification

There are no additional S3 leases, pending-binding gates, composite release records, or bundle composition hashes. Existing Terraform state locks, workflow concurrency, profile promotion checks, and contract bridge-claim resume handling remain. Contract recovery paths are scoped by installation, generation, selected Portal, and network. Failed deployments still upload their resume files. Coordinate workstation operations; never delete funding state merely to retry a deploy, and settle pending work before changing protocol bindings.

`pnpm --filter @obsidion/deployment-control test` checks name derivation, sibling separation, stable identity across generations, and distinct active/archive URLs. Passkey, secret, and deployer tests cover the runtime namespaces. Mocked Terraform plans require Terraform 1.11 or newer:

```sh
terraform -chdir=iac/playground-app init -backend=false -lockfile=readonly
terraform -chdir=iac/playground-app test -test-directory=installation-tests
```

These checks create no AWS resources. Review live Terraform plans and run the funded migration rehearsal before relying on an installation for tests.

---
title: Named dev installations and same-origin migration
---

# Named dev installations and same-origin migration

`dev/<installation>` selects an independent wallet installation inside the existing dev AWS account. Its identity survives a v5 (`next`) to v6 (`v6`) upgrade. The checked-out contracts package selects the generation; changing branches does not create a new installation.

| Property | `dev/migration-a` |
| --- | --- |
| Wallet origin | `https://wallet.migration-a.dev.zk.money` |
| Passkey RP | `migration-a.dev.zk.money` |
| Backend names | `obsidion-dev-migration-a-<service>` |
| Secrets | `/obsidion/dev/deployments/migration-a/<service>/` |
| Config profiles | `https://cdn.migration-a.dev.zk.money/profiles/<generation>/current.json` |
| Profile IDs | `dev-migration-a-v5`, `dev-migration-a-v6` |
| Terraform key | `iac/envs/dev/deployments/migration-a/terraform.tfstate` |
| Postgres databases and login roles | `dev_migration_a_account_service`, `dev_migration_a_zkmoney_api` |
| Private deployment state | `obsidion-deploy-state-dev-migration-a` |

The VPC, subnets, NAT, ALB/listener, ECS cluster, image repositories, RDS instance, and bastion come from dev's default installation. Each named installation creates its own ECS workloads, ALB host rules, certificates, CDN distributions, buckets, service roles, secret namespaces, databases, and wallet contract address space. `dev`, `staging`, and `prod` retain their existing resource names and state keys; `dev/default` resolves to `dev`.

## Register an installation

Use Node 24, the repository's pinned pnpm, Terraform, AWS CLI v2 with conditional S3 write/delete support, and the normal wallet contract toolchains. Copy [`deployments/dev/migration-a.example.json`](../deployments/dev/migration-a.example.json) to `deployments/dev/migration-a.json` and replace every `REPLACE` value. The example is deliberately undeployable. Commit the completed descriptor to both deployment branches.

The descriptor selects `registrationMode: "test"` for direct testnet registration or `"campaign"` for campaign admission (the default when omitted). Test mode pairs the existing wallet and account-service bypasses; it is available only to named dev installations. Campaign mode requires a campaign front configured for the installation's RP. The descriptor also holds an owner, two consecutive ALB priorities beginning at `listenerPriority` (1000–49998), and a binding for each supported generation. `target resolve` rejects priority overlap, invalid inputs, or a Portal or NameRegistry shared with a sibling descriptor. Reserve priorities by merging descriptors before dispatching deployments. A descriptor must exist in the selected source branch; examples do not reserve resources.

Provision the upstream compositions through Oxide's deployer first. For A and B to be independent, their accounts/NameRegistry, resolver state, mutable bridges, and ClaimFPC configuration must be independent. Sharing a testnet, factory, or compatible fleet does not establish that independence. Two app labels can still resolve to the same contracts. Record the real manifest URL, Portal, source commit, NameRegistry, node URL, and rollup version. Within A, its v5 and v6 bindings may deliberately share the account authority required for migration. Additional assets belong in that installation's `assets` list and must point to its own provisioned bridges; the default dev asset list is not inherited.

```sh
scripts/deployctl target resolve --target dev/migration-a
```

Review the resulting origin, RP, state key, secret prefix, generation, node, and protocol pins before running a deployment. The manifest gate checks the selected entry's source pin, chain, rollup, and NameRegistry. The contract deployer also checks the node's chain and rollup before it sends transactions. Existing bridge bootstrap records retain their own chain-incarnation checks.

## Publish the shared foundation once

The default dev state publishes a non-secret JSON fact at `/obsidion/dev/facts/foundation`. Named states read it; they do not own those resources. Apply the shared changes to the default state from the branch matching its currently deployed generation. If default dev already runs v6, use the v6 companion branch. Review the plan: `core`, `ecr`, and `bastion` move to indexed module addresses through explicit `moved` blocks, with their existing AWS identities preserved.

```sh
AWS_PROFILE=zkmoney-dev scripts/deployctl infra plan --target dev
AWS_PROFILE=zkmoney-dev scripts/deployctl infra deploy --target dev
```

Use the existing account bootstrap and IAM configuration. The dev deploy role is account-wide; installation namespaces isolate workloads and state, while the shared account remains a common operational trust boundary.

## Bring up v5

Start on the v5 branch with the completed descriptor. Seed this installation's secrets using the existing manifest, with fresh installation-owned keys and passwords. Preserve those secrets for its later v6 deployment. Authorize its domain-owner key in its own upstream accounts composition and fund its deployer as in the normal dev procedure. Register the new wallet origin with Google OAuth when testing Google authentication. External provider configuration still needs its normal setup. The example selects test registration, so creating a test account does not require a campaign credential from another RP.

```sh
AWS_PROFILE=zkmoney-dev iac/scripts/seed-secrets.sh dev/migration-a
```

Bootstrap infrastructure before a complete release. The workflow's `bootstrap_infra=true` is restricted to dev with backend deployment disabled; it avoids reading task-definition families that do not exist yet. For a workstation:

```sh
AWS_PROFILE=zkmoney-dev \
  TF_VAR_account_service_track_deployed_image=false \
  TF_VAR_oidc_jwk_cron_track_deployed_image=false \
  TF_VAR_zkmoney_api_track_deployed_image=false \
  scripts/deployctl infra deploy --target dev/migration-a
```

Run [`iac/scripts/rds-bootstrap.sh`](../iac/scripts/rds-bootstrap.sh) on the shared bastion with `TIER=dev`, `TARGET_INSTALLATION=migration-a`, `AWS_REGION=eu-west-2`, and the installation root's `rds_endpoint`, `rds_port`, and `rds_master_secret_arn` outputs. It derives the scoped database names and SSM paths and revokes PUBLIC connectivity to the named databases. Do not copy the default dev DATABASE_URL. The shared RDS server and master credentials remain administrative resources; application roles receive privileges on their own database.

Build the contracts and workspace using the normal clean-checkout commands. For a local wallet build, provide the ordinary dev build secrets and admission settings, then use the target-aware build wrapper:

```sh
pnpm build-contracts
pnpm codegen
pnpm build:web-deps
.github/scripts/build-target-wallet.sh dev/migration-a
```

The wrapper overrides the installation's node, profile, account-service endpoint, origin, RP, and same-origin metrics route after the shared dev build inputs. It emits `deployment-build.json` with the source commit and a digest over the complete artifact tree. Publication verifies the digest and installation metadata before uploading. The `/svc/usage` route is seeded to this installation's API.

Use `Deploy zkMoney` from the v5 branch, with target `dev/migration-a`, all layers selected, and `bootstrap_generation=true` for the first v5 profile. The workstation equivalent, with an already-built wallet bundle, is:

```sh
AWS_PROFILE=zkmoney-dev scripts/deployctl all deploy \
  --target dev/migration-a --web --promote --bootstrap-generation
```

Leave deployed-image tracking disabled only for the first infrastructure apply; enable it after the first backend roll, as in the existing tier bring-up procedure. A complete release validates the actual backend image tags/digests, profile/artifact pin, wallet digest, and protocol binding. It records an immutable composition under `releases/<sha256>.json` in the private state bucket and conditionally advances `releases/current.json`. Each fresh named deployment run allocates a new profile version, including redeployments of the same source commit; stored named versions cannot be corrected in place. Workstation deployments use a private profile-composition directory per run. Partial infrastructure, backend, or wallet operations remain available through their existing commands; only a complete composed deployment produces this release record.

## Upgrade the same installation to v6

Create the v5 test account, passkey, and funded source state at `https://wallet.migration-a.dev.zk.money`. Keep the same browser profile and storage. Record the active v5 profile version and release digest. Create B as a separate control installation if the test needs an unaffected sibling.

Switch to the v6 companion branch with the same installation descriptor. Use that branch's normal generation-v5 source-bundle procedure and pinned source manifest; the named-installation layer does not replace or bypass that verification. The current source-generation pin must match the source code revision intended for the test, including the v5 node-version compatibility fixes. Provide the v6 build's existing source-node API key inputs when required.

Dispatch the same complete deployment with target `dev/migration-a` and `bootstrap_generation=true` for its first v6 profile. The v6 publisher snapshots A's promoted v5 **version URL**, expected profile ID, and exact version as its `previousGenerationProfile`. Later v6 releases retain that ancestor. Release validation refuses another installation's history or a mutable `current.json` ancestor. The shared code on the v5 branch does not implement the migration runtime; the v6 branch composes its existing runtime with the same installation support.

Reload the existing origin without clearing localStorage, IndexedDB, OPFS, or passkeys. Exercise source discovery, freeze/refund where applicable, destination settlement, and interrupted/reloaded migration progress. Check B still has its own profile, generation, backend data, and funds. Deployment validation is not evidence that this browser migration has passed; record the live rehearsal separately.

## Failure and recovery

Contract deployments acquire a conditional S3 lease per installation. A failed or interrupted deployment leaves `contracts-binding.json` pending. Resume with the same generation, rollup, and upstream binding before switching them. Resume files remain separated under `installations/<profile-prefix>/<generation>/<rollup>/<network>/`; the deployment uploads them even when the deployer fails. Never remove those files to retry a bridge.

If a process dies without releasing `contracts-lease.json`, inspect its owner and start time and confirm the process stopped before removing the abandoned lease. There is no automatic expiry that could allow a second funder to race the first. GitHub serializes dev deployment workflows across branches. For workstation operations, serialize complete releases; the contract lease protects funding and conditional profile/release writes reject stale pointer updates, but the cloud deployment is not a transaction across ECS, S3, and CloudFront. A failed final promotion can require a new complete deployment to reconcile already-published layers.

Keep v5 profiles, artifacts, and recovery state when deploying v6. The wallet publisher retains existing hashed assets and generation bundles. The existing unhashed SQLite files still follow the wallet hosting contract; this change does not add a general guarantee that every old tab can spawn workers after a new publish. Do not reset an installation by changing its ID or deleting its state. Decommission only after funds and pending claims have been settled and recovery material retained.

## Local verification

`pnpm --filter @obsidion/deployment-control test` covers target identity, sibling refusal, immutable ancestry, and wallet artifact integrity. Package tests cover passkey RP selection, secret namespace validation, metrics routing, and resume-state separation. The Terraform plan tests use only mocked providers and require Terraform 1.11 or newer for plan-time mock values:

```sh
terraform -chdir=iac/zkmoney-app init -backend=false
terraform -chdir=iac/zkmoney-app test -test-directory=installation-tests
```

These checks do not create AWS resources. A real reviewed plan, provisioning of independent Oxide components, and the browser migration rehearsal remain deployment-time verification.

---
title: Cloud console inventory and extraction record
---

# Cloud console inventory and extraction record

This record is the P0 inventory for ULT-1098 under parent ULT-1097. It records the import source, the destination repository, the resources that exist or are absent, the selected implementation path, and the decisions and owners that later units need. The path-level extraction manifest is [`cloud-console-import-manifest.json`](cloud-console-import-manifest.json).

Observed on 2026-09-24. P0 is not complete: the blocking prerequisites below have no recorded answer yet. Do not read this record as evidence that any console infrastructure, Google client or database access exists.

## Evidence sources and access

| Source | Access in this inventory | Result |
| --- | --- | --- |
| `aztec-labs-eng/obsidion-wallet` git history and GitHub API | Read, as an active organization member | Source SHA, stack pull requests, environments, secret and variable names, workflow runs |
| `aztec-labs-eng` organization | Read of repositories, settings and code search | Destination absence; no console code on any default branch |
| `aztec-labs-eng/iac` (company AWS infrastructure) | Read of the default branch `master` at `97b8ebc65` | Account list, OIDC role factory, company VPC ranges |
| AWS accounts | None. `aws sts get-caller-identity` found no credentials | Every live AWS fact is unverified |
| Google Cloud and Workspace | None. `gcloud auth list` returned no account | OAuth client and Workspace settings are unverified |

Secret values, Terraform state contents and report contents were not read. Secret and variable names were listed only to check for console configuration.

## Source provenance

The import source is `aztec-labs-eng/obsidion-wallet` at `2ac305189938b885808c9c496ee9951868a585c3`. This SHA equals the `headRefOid` of PR #1640, which is closed and unmerged (closed 2026-09-24T11:04:10Z). The commit exists locally and through the GitHub API.

| Pull request | Issue | Head | Base branch | State |
| --- | --- | --- | --- | --- |
| #1635 | ULT-923 | `2c9e2cf06` | `next` | closed, unmerged |
| #1636 | ULT-924 | `6e6887fe5` | #1635 branch | closed, unmerged |
| #1638 | ULT-925 | `163043daf` | #1636 branch | closed, unmerged |
| #1639 | ULT-926 | `03d3ded06` | #1638 branch | closed, unmerged |
| #1640 | ULT-927 | `2ac305189` | #1639 branch | closed, unmerged |

The manifest covers the union of the files that these five pull requests change, plus the unchanged files of the two copied lib module directories. It has 119 files present at the source SHA and 9 files that PR #1639 deletes. Each entry records the git blob ID, SHA-256, byte size, the blob at the same path on wallet baseline `517dbba75`, and one or more targets with owning unit, repository, destination path and action.

| Action | Meaning |
| --- | --- |
| `import-adapt` | Copy into the console, then change imports, paths and configuration |
| `import-split` | Copy only the console part of a shared file |
| `import-template` | Copy a lib module file from the source SHA; the console owns it after import |
| `provider-fixture` | Check in a copy under `tests/fixtures/provider/` with `SOURCE.json` provenance |
| `rewrite` | Use as a reference; write a new file |
| `split` | Divide a document between console and wallet owners |
| `wallet-move`, `wallet-reapply`, `wallet-split` | Reapply on current wallet `next` in the named wallet unit |
| `wallet-reapply-after-readiness` | Forwarding removal; W3 applies it only after R1 readiness |
| `exclude` | Old monorepo workspace configuration; not imported |

Facts that the manifest also records:

- The source repository has no root `LICENSE` or `NOTICE` file, and no imported path contains one. Attribution is the source repository, SHA and path in the console import commit and in `tests/fixtures/provider/SOURCE.json`.
- The source lockfile overrides `react` and `react-dom` to 19.2.0. The web package manifest declares 19.1.0. The console imports the resolved 19.2.0.
- The source image is `node:22-trixie-slim`, runs as the `node` user and exposes port 8086. Source CI uses Node 22 and pnpm 9.14.4.
- Seven lib module files are copied from the source SHA. Five of them differ from the same paths on wallet baseline `517dbba75`; `cloudfront-origin/outputs.tf` and `ecs-service/README.md` are identical. The current wallet versions are not interchangeable with the source versions.
- The source web app imports `Card`, `PrimaryGradientButton` and `ZkMoneyRoot` from `@obsidion/web-ds` in `src/App.tsx` and the design-system CSS in `src/main.tsx`. C1 replaces both with console-owned components and tokens.
- The source maintenance CLI imports `metricsEnvironment` from `../environment.js`, which PR #1639 created. On the wallet baseline, `metricsEnvironment` is in `src/posthog/environment.ts` with the PostHog helpers. W2a extracts only `metricsEnvironment` into `src/environment.ts` and updates its call sites. The other helpers stay in `src/posthog/environment.ts`.
- Wallet baseline migrations end at `008_error_report_delivery.sql`. Open PR #1768 adds `009_error_report_env.sql` and `010_posthog_passkey_cursor.sql`, so W1 lands the source migrations 009, 009a and 009b as 011, 011a and 011b. The provider fixtures keep the source names until C2 re-pins them to the landed W1 SHA.

## Destination repository

C1 created `aztec-labs-eng/cloud-console` on 2026-09-24T15:47:44Z. Before that, `GET /repos/aztec-labs-eng/cloud-console` returned 404 for an active organization member. A read of the repository after creation returned:

| Field | Value |
| --- | --- |
| Visibility | `private` |
| Repository ID | `1385837775` |
| Owner ID | `278675722` (`aztec-labs-eng`) |
| Default branch | `main` |
| `allow_forking` | `false` |
| OIDC subject customization | `use_default: true`, `use_immutable_subject: true` |
| OIDC subject prefix | `repo:aztec-labs-eng@278675722/cloud-console@1385837775` |

This is the repository identity only. No AWS role trusts it yet, no workflow token has been exchanged, and the GitHub environment protections are not configured.

`obsidion-wallet` uses the name-based prefix `repo:aztec-labs-eng/obsidion-wallet` (`use_immutable_subject: false`). A role for the console must trust the immutable prefix:

- Wallet `iac/modules/lib/github-oidc-role` builds subjects as `repo:${var.repo}:<suffix>` and does not validate `var.repo`. Passing `aztec-labs-eng@278675722/cloud-console@1385837775` produces the correct subject, but the variable description says `owner/name`. W0 documents or adds an explicit-subject input and tests both forms.
- Company `aztec-labs-eng/iac` `terraform/oidc` has a `sub_repo` override for repositories that emit immutable subjects.

Access requirements:

- Normal clone, install, build and test need no access to `obsidion-wallet`, no private registry and no cross-repository token.
- Only the explicit fixture sync command reads `obsidion-wallet`, at a pinned SHA, through the contents API. It needs a read-only credential scoped to that repository. It runs outside normal CI.
- The resolved dependency graph must contain no `@obsidion/*`, `@aztec/*` or `@oxide/*` package.
- Collaborator and team access for the repository is a pending decision (B6).

## Existing console resources

Expected names come from the source Terraform module. Only the stack's own configuration defines them. "Absent" means a direct read found nothing. "Unverified" means no read was possible.

| Resource | Expected identity in source | Evidence | Status |
| --- | --- | --- | --- |
| GitHub deploy environment | `cloud-console` in `obsidion-wallet` | Environment list has no `cloud-console` entry | Absent |
| GitHub deploy secret and variable | `AWS_DEPLOY_ROLE_CLOUD_CONSOLE`, `CLOUD_CONSOLE_REGION` | Not in repository, `staging` or `production` secret and variable names | Absent |
| Console workflows | `ci-cloud-console.yml`, `deploy-cloud-console.yml` | Not registered on the default branch; no run for the source SHA; the stack branches ran only CI, preview and review workflows | Never run |
| Console code on default branches | Any `cloud-console` path | Organization code search returns no match (before C1 created the repository) | Absent |
| Console host and DNS record | `var.host`, no default | No console record in the wallet account roots | No host was ever chosen in source |
| Google web OAuth client | Callback `https://<host>/auth/google/callback`, scopes `openid email` | No Google access | Unverified |
| Central SSM parameters | `/cloud-console/GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `SESSION_KEYS`, `CURSOR_KEY`, `ENVIRONMENTS` | No AWS access | Unverified |
| Replay table | DynamoDB `cloud-console-oauth-transactions` | No AWS access | Unverified |
| ECS | Cluster `cloud-console`, service and task family `cloud-console-api`, log group `/ecs/cloud-console-api` | No AWS access | Unverified |
| IAM | `cloud-console-execution`, `cloud-console-api-task` | No AWS access | Unverified |
| Network and edge | ALB `cloud-console`, security groups `cloud-console-alb` and `cloud-console-api`, CloudFront distribution, Route 53 record | No AWS access | Unverified |
| ECR and image digests | Repository `cloud-console` | No AWS access; no run of the deploy workflow exists on the stack branches | Unverified; no known digest |
| Terraform state | Root `iac/cloud-console` uses `backend "s3" {}` with no committed bucket or key | No backend configuration in source; no AWS access | No known state |
| Reader logins and parameters | `cloud-console-error-report-reader-<database-id>`; registry `parameter` per environment | No database access | Unverified |
| Read model on live databases | Source migrations 009, 009a, 009b | Wallet `next` has no cloud-console read-model migration, so no image built from `next` applies it | Unverified for any image built from the stack |

The PR #1636 description states that no live deployment or secret change was made. That is an author statement, not a live check.

## Selected implementation path

C3 bootstraps new resources. No adoption work is planned. On GitHub, no run of the stack's deploy workflow exists, and its environment, secret and variable are not present in the repository or environment listings. The source defines no host, backend key or state location. AWS and Google state is unknown: a manual apply from a workstation would leave no GitHub record.

This selection depends on blocking prerequisite B4: a read-only check in both wallet accounts that finds none of the resources listed above. If that check finds any of them, P0 reopens to record the exact resources and one adoption plan before C3 starts. C3 must not carry both paths.

## Hosting account, region and network

### Decision

The user selected the wallet staging account in `eu-west-2` (release `hosting-staging-1`, recorded by the manager in `releases/hosting-staging-1.json`). The account ID in current wallet configuration is `482881544723`. W0 works in `iac/accounts/staging`. The existing staging tier VPC is the first VPC candidate. Its live VPC and subnet IDs and CIDRs are unverified (B5).

This decision does not approve a live apply. Missing identities, the network proof and operational owners remain open. The decision also does not accept the shared-account read capability in B8.

### Accounts

| Account | ID | Source | Notes |
| --- | --- | --- | --- |
| Company management ("Labs", SSO name `aztec`) | `278380418400` | `aztec-labs-eng/iac` `terraform/sso`, `terraform/oidc` | Hosts the company OIDC role factory |
| Wallet staging tier (company SSO name `obsidionnonprod`) | `482881544723` | `iac/zkmoney-app/environment.tf`; company `terraform/sso` | Selected hosting account. Staging `zkmoney-api` database |
| Wallet prod tier | `478111025638` | `iac/zkmoney-app/environment.tf` | Production `zkmoney-api` database. Not listed in the company SSO or account-baseline account lists |
| Other company members | `identity`, `enclave`, `aurelius`, `aureliusops`, `oxide`, `rpcs` | `aztec-labs-eng/iac` `terraform/account-baseline` | None is a tooling or shared-services account |

### Region

All wallet tier and account roots run in `eu-west-2`, and `iac/zkmoney-app` rejects any other region. CloudFront certificates use `us-east-1`.

### Network ranges from checked-in configuration

| Network | CIDR | Source |
| --- | --- | --- |
| Wallet staging tier VPC | `10.0.0.0/16`; public `10.0.0.0/24`, `10.0.1.0/24`; private `10.0.10.0/24`, `10.0.11.0/24` | `iac/modules/app-tier/modules/core/variables.tf` defaults; `iac/zkmoney-app` passes no override |
| Wallet prod tier VPC | Same as staging | Same |
| Launch campaign VPC | `10.84.0.0/16` | `iac/launch-campaign/rds.tf`; not a console source |
| Company `setup` VPC, `eu-west-2` | `10.0.0.0/16` and `10.1.0.0/16` | `aztec-labs-eng/iac` `terraform/vpc/eu-west-2`; the file does not name its account |
| Company VPC, `us-east-2` | `10.2.0.0/16` and `10.3.0.0/16` | `aztec-labs-eng/iac` `terraform/vpc/us-east-2` |

Live CIDRs, route tables and endpoint DNS names are unverified (B5).

### Database endpoints and access rules

| Environment | RDS instance | Database | Class | Multi-AZ | Ingress rule | Backup retention |
| --- | --- | --- | --- | --- | --- | --- |
| Staging | `obsidion-staging-db` | `zkmoney_api` | `db.t4g.micro` | No | TCP 5432 from the tier ECS task security group and the bastion security group | 7 days (module default) |
| Production | `obsidion-prod-db` | `zkmoney_api` | `db.t4g.small` | Yes | Same | 7 days (module default) |

Values are from `iac/modules/app-tier` and `iac/zkmoney-app` with `name_prefix = "obsidion-<env>"`, and from `iac/scripts/rds-bootstrap.sh`. Database administrators reach RDS through the tier bastion over SSM. The RDS instances use a managed master password in Secrets Manager.

### Network constraints

- If the console tasks run in the staging tier VPC, the staging database is in the same VPC. W1b adds an RDS ingress rule on 5432 that references the console task security group. No gateway or endpoint is needed for staging.
- The staging and prod tier VPCs have the same checked-in CIDR and the same private subnet ranges. If the live ranges also overlap, the staging tier VPC cannot reach the production database through VPC peering or a transit gateway.
- The console reader verifies the RDS certificate chain and the exact configured hostname. The production path must keep a connection hostname that matches the RDS certificate identity.
- The RDS security groups allow only each tier's own ECS tasks and the bastion.
- The staging tier VPC is managed by the wallet `iac/zkmoney-app` staging state. C3 takes its VPC and subnet IDs as inputs and does not manage them.

### Production path candidates

This comparison assumes that the live tier ranges match the checked-in ranges. If B5 finds non-overlapping live ranges, peering becomes possible and this comparison must be repeated. Peering would also give staging workloads a network route to the prod VPC, limited by route tables, network ACLs and security groups.

| Design | Overlapping ranges | Multi-AZ failover | TLS hostname | Assessment |
| --- | --- | --- | --- | --- |
| VPC Lattice resource gateway in the prod tier VPC, ARN-type resource configuration for the prod RDS instance, shared through AWS RAM to the staging account; resource endpoint in the staging tier VPC | Not affected | The ARN-type configuration tracks the RDS instance; confirm in a test | Needs private DNS on the endpoint, or a private hosted zone, so the RDS endpoint name resolves to the endpoint | Preferred candidate |
| Network Load Balancer with IP targets and a PrivateLink endpoint service | Not affected | RDS IP changes need a target updater | Needs a private hosted zone | Rejected: failover needs extra automation |
| Private NAT gateway with a routable secondary CIDR | Handled by address translation | Follows DNS | The RDS name resolves to an overlapping address; needs a DNS override | Rejected: more components and DNS overrides |
| VPC peering or transit gateway | Blocked | Follows DNS | Works | Only if B5 finds non-overlapping ranges |

The W1b preparation in `tasks/ULT-1104/preparation.md` proposed a resource gateway in both tier VPCs. With the console in the staging tier VPC, the staging gateway is not needed, so this record keeps only the production gateway.

The Lattice design becomes the selected production path (B2) only after these checks pass:

- B5 confirms the live VPC IDs, subnet IDs and CIDRs of both tiers, and that the prod range overlaps the staging range.
- A test connects with `verify-full` TLS to the prod RDS endpoint name through the endpoint in the staging tier VPC.
- A read through the endpoint continues after an RDS failover or reboot.
- The prod account `478111025638` can share the resource configuration with `482881544723`. The prod account is not in the company account lists, so the check confirms that both accounts are in one AWS Organization or that this resource type allows sharing outside it.

If the design is selected, W1b implements the provider side in wallet `iac`: the prod resource gateway, resource configuration, RAM share, and prod RDS ingress from the resource gateway security group. C3 implements the consumer side in the console repository: the resource endpoint, private DNS or hosted zone, and task security group egress. W1b, C3 and P0 confirm the final design together against AWS documentation and the live inventory.

### Reader secret location

Reader secrets must not use the `/obsidion/` SSM path. The tier ECS execution role reads `/obsidion/*` (`iac/modules/app-tier/modules/core/ecs.tf`), the bastion reads and writes `/obsidion/*` (`iac/modules/lib/bastion`), and every `lib/ecs-service` task role reads `/obsidion/<env>/common/*` and its own service path. All of them hold SSM-scoped `kms:Decrypt` on `*`, so any of them with a matching `ssm:GetParameter` grant can decrypt a `/obsidion/` secret encrypted with `aws/ssm`.

Use a dedicated path, such as the W1b proposal `/cloud-console-reader/<tier>/error-reports`, and a customer-managed KMS key per tier. The key policy grants `kms:Decrypt` only to the reader role. The account principal in the key policy receives key administration actions but not `kms:Decrypt`, so the existing IAM grants of `kms:Decrypt` on `*` do not apply to this key. The key policy also grants SSM-scoped `kms:Encrypt` and `kms:GenerateDataKey` to the operator principal that writes the parameter. The value includes an RDS CA bundle. Use the regional bundle for the database's region; the global bundle does not fit in one parameter. The regional bundle plus the serialized credential can exceed the 4 KB limit of the SSM standard tier, so the parameter may need the advanced tier, which allows 8 KB, has a charge and cannot be changed back to standard ([parameter tiers](https://docs.aws.amazon.com/systems-manager/latest/userguide/parameter-store-advanced-parameters.html)). The W1b writer, `iac/scripts/cloud-console-reader-secret.sh` at W1b commit `0979aaac1` (draft PR #1963), stores the parameter with Intelligent-Tiering and rejects a serialized UTF-8 value over 8,192 bytes before the provisioner changes the database password.

## Terraform state and release authority

| Root | Backend | Applied by |
| --- | --- | --- |
| Wallet `iac/accounts/staging` | `obsidion-tfstate-staging`, key `iac/envs/staging/core/terraform.tfstate`, `eu-west-2`, S3 lockfile | Workstation only, never CI |
| Wallet `iac/accounts/prod` | `obsidion-tfstate`, key `iac/envs/prod/core/terraform.tfstate` | Workstation only, never CI |
| Wallet `iac/zkmoney-app` | `obsidion-tfstate-<env>` through `iac/scripts/tf.sh` (`obsidion-tfstate-prod` for prod), key `iac/envs/<env>/app/terraform.tfstate` | Staging: `deploy-infra.yml`; prod: the `Terraform apply — iac/zkmoney-app` step of `deploy-new-version.yml`; both as `github-actions-admin-<tier>` |
| Company `terraform/oidc` | `aztec-terraform`, key `iac/oidc`, `eu-west-2` | `aztec-labs-eng/iac` `terraform-apply.yml` after merge |
| Console root | None | None |

Wallet CI roles are `github-actions-admin-staging` and `github-actions-admin-prod` with `AdministratorAccess`. They must not become the console's deploy identity: W0 creates scoped plan and deploy roles.

Two administrator paths exist:

- Wallet accounts: add roles in `iac/accounts/<account>` with `iac/modules/lib/github-oidc-role`. An account administrator applies it from a workstation. CODEOWNERS for `/iac/` lists `@randyquaye`, `@michaelelliot`, `@porco-rosso-j` and `@madztheo` as reviewers.
- Company accounts: add an entry to `aztec-labs-eng/iac` `terraform/oidc/roles.tf`. The root creates `gha-<org>-<repo>` with `AztecPermissionBoundary`. `aztec-labs-eng` repositories are allowed in all accounts, but the root configures providers only for the Labs, `aurelius` and `aureliusops` accounts. CODEOWNERS for that repository is `@charlielye`.

With the staging account selected, W0 uses the wallet path in `iac/accounts/staging`. "Destination repository" records how that module handles the console's immutable OIDC subject. The console needs a new state location in the staging account, with encryption and access limited to the console plan and deploy roles. The wallet plan role `github-actions-plan-staging` can list `obsidion-tfstate-staging` and read the app state key in it, so a console state object in that shared bucket needs a separate access decision.

### Shared-account read capability

The console plan and deploy roles in W0 commit `d5855b564` (draft PR #1962, `iac/accounts/staging/cloud-console.tf`) need `elasticloadbalancing:DescribeRules` and `ecs:DescribeTaskDefinition`. AWS gives neither action a resource type, so both roles can read every listener rule and every task definition's container settings in the staging account.

In checked-in configuration, `iac/zkmoney-app/environment.tf` sets `origin_verify_enabled` to `true` only for prod, and the prod tier runs in the separate account `478111025638`. The staging wallet listener rules in source therefore contain no origin-header value. This is a source fact: the live staging configuration is unverified.

Two reads remain regardless. Wallet roles that hold `DescribeRules` can read the origin-header condition on the console's listener rule. Task-definition container settings are readable by both wallet and console roles that hold `DescribeTaskDefinition`.

## Owners

No operational owner is recorded for any console responsibility. CODEOWNERS entries are code reviewers, not operational owners. The Linear assignee of ULT-1097 and ULT-1098 is the requesting user; that assignment does not record operational ownership.

| Responsibility | Status | What the owner records |
| --- | --- | --- |
| Console application and releases | Unassigned (B3) | Host, release approvals, known-good image |
| Hosting account root and backend (`iac/accounts/staging`) | Unassigned (B3) | Backend, plan and deploy roles, allowed GitHub subjects |
| Network | Unassigned (B2, B3) | Private path per environment, routes or endpoints, security rules |
| Databases (`zkmoney_api` in both tiers) | Unassigned (B3) | Reader provisioning, connection budget, grant audits, rotation |
| Google Workspace and OAuth client | Unassigned (B3) | Hosted domain `aztec-labs.com`, Internal consent, app access, MFA, client and callback |
| Source access (fixture sync) | Unassigned (B3) | Read-only credential for `obsidion-wallet` contents |
| Retention cadence and backups | Unassigned (B7) | Physical purge approval, backup retention |
| Historical PostHog `error_reported` events | Unassigned (B7) | Retain or delete, including downstream copies. Does not block extraction |

## Blocking prerequisites

| ID | Prerequisite | Decided or done by | Closes when |
| --- | --- | --- | --- |
| B1 | Select the hosting account, region, VPC and subnets | User; wallet infrastructure owner for live IDs | Account `482881544723` and `eu-west-2` are selected (`hosting-staging-1`). Open: the live VPC and subnet IDs of the staging tier VPC |
| B2 | Select the private network path to the production database | Network owner, with W1b and C3 | The Lattice candidate passes the checks in "Production path candidates", or another design is recorded with the same evidence |
| B3 | Name the console, account-root, network, database, Workspace and source-access owners | User | Names recorded in the owner table |
| B4 | Read-only AWS absence check for every resource in "Existing console resources", in both wallet accounts; Google check for an existing console OAuth client | Holders of read access to those accounts and to the Google project | Command output summaries attached with dates; the bootstrap path is confirmed or P0 reopens |
| B5 | Read live VPC CIDRs, route tables, RDS endpoint names and security groups for both tiers | Wallet infrastructure owner | Live values replace the checked-in values in this record |
| B6 | Set the access policy for `aztec-labs-eng/cloud-console` | User | Admin and write teams recorded |
| B7 | Name owners for retention cadence, backup policy and PostHog history | User | Names recorded; the PostHog decision may stay open |
| B8 | Check the live staging listener rules and task definitions against "Shared-account read capability" before the console plan and deploy roles are enabled | Account-root and network owners (B3), with the read-only access used for B4 and B5 | No live staging listener rule contains a wallet origin-header value, or a mitigation or owner decision is recorded. Repeat if staging enables origin verification |

## Handoff by unit

- **C1** has started and created the repository. It has the manifest and the access requirements. It does not need B1–B5, B7 or B8.
- **W1** can start. It lands the read-model migrations under the numbers in "Source provenance", reapplies the reader provisioner, moves the provisioner and index tests into `zkmoney-api`, and replaces the console retention import with a provider-owned constant.
- **W0** can prepare code in `iac/accounts/staging`: scoped plan and deploy roles that trust the immutable subject in "Destination repository", and a console state location. An account administrator applies it from a workstation; that apply is held. Enabling the roles also waits on B8.
- **C3** bootstraps with `deployment_ready = false` and zero tasks in the staging account, takes the staging tier VPC and subnet IDs as inputs, and publishes the task role and task security group for W1b. It needs the live IDs from B1, the B4 check and W0 outputs. It performs no adoption.
- **W1b** can prepare topology-neutral IAM and secret code now: a reader role per tier trusted only by the console task role, with the secret location in "Reader secret location". The staging ingress rule in "Network constraints" needs the C3 task security group. The production path needs B2 and B5. Each reader parameter holds SecureString JSON `{ "connectionString", "ca" }`.
- **W2a**, **W2b** and **W3** take their paths from the manifest.

## Settled choices

These choices are fixed for v1 and are not reopened by this inventory:

- The console has its own UI, components and tokens. It does not publish, vendor or depend on the wallet design system.
- Provider fixtures are checked into the console with SHA and checksum provenance. Provider tests stay in the wallet. Consumer tests stay in the console.
- Report maintenance stays manual: preview, then an explicit execute.
- zk.money is the only v1 provider. The v1 audience is verified Google Workspace members of `aztec-labs.com` (`email_verified` and exact `hd`). Adding another company project requires a separate identity and access decision.

## Acceptance status

| Criterion | Status |
| --- | --- |
| Durable Markdown inventory and extraction manifest, with dates and evidence, without credentials or report contents | This record and the manifest. Attaching them to the Linear issue is pending |
| Destination, account, region, VPC, network design, state owner and bootstrap or adoption path selected | Destination created by C1. Account and region selected (`hosting-staging-1`). Staging tier VPC is the first candidate; live IDs open (B1, B5). Bootstrap path selected pending B4. Production network path and state owner open (B2, B3) |
| W0, C1, C3 and W1b requirements recorded | Recorded above. Live values for C3 and W1b depend on B1, B2 and B5 |
| Retention, backup and PostHog history owners named | Open (B7) |

# iac/

Terraform for everything zk.money runs in AWS. Start here if you need to change infrastructure, deploy by hand, or operate a tier.

For how the pieces fit together at runtime, read [System architecture](../docs/architecture/README.md) first.

## At a glance

| | dev | staging | prod |
| --- | --- | --- | --- |
| AWS account | `537528034684` | `482881544723` | `478111025638` |
| SSO profile | `zkmoney-dev` | `zkmoney-staging` | `zkmoney-prod` |
| App tier region | `eu-west-2` | `eu-west-2` | `eu-west-2` |
| Campaign region | `eu-west-2` | `us-east-1` | `us-east-1` |
| DNS zone | `dev.zk.money` | `staging.zk.money` | `zk.money` |
| Aztec network | testnet | testnet | mainnet |
| Deploys from | dispatch from any allowed branch | dispatch from an allowed ref | `v<semver>` release tag (optional `-bootstrap` suffix), or code-only dispatch from `main` |

CloudFront certificates and CloudFront WAFs always live in `us-east-1`, whatever the tier's region.

## Terraform roots

A root is a directory you run `terraform` in. Each has its own state.

| Root | What it owns | State (bucket / key) | Applied by |
| --- | --- | --- | --- |
| [`accounts/dev`](accounts/dev/README.md) | `dev.zk.money` and `plyg.zk.money` zones, dev and playground CI roles | `zkmoney-tfstate-dev` / `iac/envs/dev/accounts/terraform.tfstate` | workstation only |
| [`accounts/staging`](accounts/staging/README.md) | `staging.zk.money` and `preview.zk.money` zones, DNSSEC, staging CI roles | `obsidion-tfstate-staging` / `iac/envs/staging/core/terraform.tfstate` | workstation only |
| [`accounts/prod`](accounts/prod/README.md) | `zk.money` zone, DNSSEC, prod CI roles, alert topics to Slack and Grafana OnCall, log forwarding to Sentinel, Mailgun DNS | `obsidion-tfstate` / `iac/envs/prod/core/terraform.tfstate` | workstation only |
| [`zkmoney-app`](zkmoney-app/README.md) | The app tier: VPC, ALB, RDS, ECS services, wallet host, config store, WAFs, alarms | `<tier bucket>` / `iac/envs/<env>/app/terraform.tfstate` | CI, or `tf.sh` |
| [`apex`](apex/README.md) | The zone apex and `www`: short-link function, distribution, certificate, alias records, site bucket | `<tier bucket>` / `iac/envs/<env>/apex/terraform.tfstate` | workstation |
| [`oxide-periphery`](oxide-periphery/README.md) | Oxide periphery infrastructure for one wallet target. The first apply creates the Etherplan backend and records bucket before switch-over. | `<tier bucket>` / `iac/envs/<target>/oxide-periphery/terraform.tfstate` | workstation |
| [`static-sites`](static-sites/README.md) | Static site buckets, distributions, and publication facts; auth-web initially | `<tier bucket>` / `iac/envs/<env>/static-sites/terraform.tfstate` | workstation; CI validates |

Tier buckets: dev `zkmoney-tfstate-dev`, staging `obsidion-tfstate-staging`, prod `obsidion-tfstate-prod`. All state is in `eu-west-2`, encrypted, and locked with S3 lockfiles (no DynamoDB).

The app root takes one flag, `-var environment=dev|staging|prod`. Every per-tier difference is an inline ternary in the root ([`zkmoney-app/environment.tf`](zkmoney-app/environment.tf)). A wrong flag for your credentials fails before planning: the root checks the caller's account id.

Playground supports multiple isolated test deployments on an independent foundation. See [Playground deployments](../docs/named-deployments.md) for account bootstrap, workflow inputs, and v5-to-v6 migration.

## Repository rename to zkmoney

The wallet's GitHub OIDC roles, including Oxide periphery deploys and static-site publishers, use `github_repo = "aztec-labs-eng/zkmoney"` and `github_sub_claim_prefix = "repo:aztec-labs-eng@278675722/zkmoney@880588873"`. The IDs are the existing organization's and repository's; [GitHub switches renamed repositories to immutable subjects](https://docs.github.com/en/actions/reference/security/oidc#immutable-subject-claims). Each role keeps its existing environment or pull-request suffix and matches the complete subject exactly.

1. Merge the rename PR, then rename the GitHub repository to `zkmoney`.
2. Run `gh api repos/aztec-labs-eng/zkmoney/actions/oidc/customization/sub` and verify that `sub_claim_prefix` matches the value above. Update any local `terraform.tfvars` overrides of `github_repo` or `github_sub_claim_prefix` to match.
3. Log in with AWS SSO and plan/apply the roots below from a workstation, following each root's Apply instructions. In dev, retain the documented targets while the state migration is pending.

   | Root | SSO profile | Roles updated |
   | --- | --- | --- |
   | `accounts/dev` | `zkmoney-dev` | App deploy, playground deploy, feature-config publish, Oxide periphery deploy (dev, devnext) |
   | `accounts/staging` | `zkmoney-staging` | App deploy, infra plan, preview, marketing, maintenance, feature-config publish, Oxide periphery deploy, static-site publish |
   | `accounts/prod` | `zkmoney-prod` | App deploy, marketing, maintenance, feature-config publish, Oxide periphery deploy, static-site publish |
   | `zkmoney-app` as staging | `zkmoney-staging` | Prod-backed wallet preview publish |

   The account roots own the periphery and static-site role policies. Include `module.oxide_periphery_deploy` and, in staging/prod, `module.static_sites` when targeting those account plans/applies.

   For the staging app root's preview role, run `iac/scripts/tf.sh staging zkmoney-app init`, then plan/apply with `-target=module.web_wallet_prod_preview_publish`.

4. Verify that the deployment and staging PR-plan workflows can assume their roles again.

Actions using these roles cannot authenticate between the rename and these applies; use SSO for the applies. The trust policies update in place, so existing role ARN secrets and variables remain valid.

## Set up your workstation

Tools: Terraform `>= 1.10` (CI pins `1.10.5`), AWS CLI v2, the [Session Manager plugin](https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager-working-with-install-plugin.html), `jq`, `psql`.

1. Add the SSO profiles to `~/.aws/config`:

   ```ini
   [sso-session obsidion]
   sso_start_url = https://ssoins-82598d979aece739.portal.ap-southeast-2.app.aws
   sso_region = ap-southeast-2
   sso_registration_scopes = sso:account:access

   [profile zkmoney-dev]
   sso_session = obsidion
   sso_account_id = 537528034684
   sso_role_name = AdministratorAccess
   region = eu-west-2

   [profile zkmoney-staging]
   sso_session = obsidion
   sso_account_id = 482881544723
   sso_role_name = AdministratorAccess
   region = eu-west-2

   [profile zkmoney-prod]
   sso_session = obsidion
   sso_account_id = 478111025638
   sso_role_name = AdministratorAccess
   region = eu-west-2
   ```

   Raw AWS CLI commands in these docs always pass `--region`, so the profile region only sets a default.

2. Log in and check you are in the right account:

   ```sh
   aws sso login --sso-session obsidion
   aws sts get-caller-identity --profile zkmoney-staging
   ```

3. Optional: share one provider download across tiers by adding this to `~/.terraformrc`:

   ```hcl
   plugin_cache_dir = "$HOME/.terraform.d/plugin-cache"
   ```

## Run Terraform

Use [`scripts/tf.sh`](scripts/README.md#tfsh) for the app root. It picks the state bucket, keeps each tier's `.terraform` data apart (`.terraform-<env>`), sets `AWS_PROFILE=zkmoney-<env>` unless you set one, and adds `-var environment=<env>`.

```sh
iac/scripts/tf.sh staging zkmoney-app init        # once per tier
iac/scripts/tf.sh staging zkmoney-app plan
iac/scripts/tf.sh staging zkmoney-app apply
iac/scripts/tf.sh staging zkmoney-app output -raw bastion_instance_id
```

Account roots are plain `terraform` with a hard-coded backend. See each account README.

`pnpm deployctl` is the same entry point CI uses. It checks your credentials belong to the target account first:

```sh
pnpm deployctl infra prepare --target staging           # plan iac/zkmoney-app
pnpm deployctl infra deploy --target staging --dry-run  # same as prepare
```

> [!IMPORTANT]
> Dispatch `CD — App Tier IAC` with `staging_app` selected, or `Deploy zkMoney` with `infra` selected, to apply staging. A local staging apply can race a dispatched run; only the S3 lock separates them. Prefer CI, and use a local apply for bring-up and break-glass work.

## I want to…

| Task | Go to |
| --- | --- |
| Understand the system | [Architecture overview](../docs/architecture/README.md) |
| See every hostname and how a request reaches a service | [Edge and network](../docs/architecture/edge-and-network.md) |
| Understand CI, deploys and release | [Delivery](../docs/architecture/delivery.md) |
| Stand up a tier in an empty account | [Stand up a tier](docs/stand-up-a-tier.md) |
| Tail logs, open a DB tunnel, roll back, rotate a secret | [Operations cookbook](docs/operations.md) |
| Run account-service, zkmoney-api or the JWK cron | [Service runbooks](docs/services.md) |
| Add a new backend service | [Add a backend service](docs/services.md#add-a-backend-service) |
| Operate the wallet CDN, `/svc` proxy or PR previews | [Web wallet hosting](docs/web-wallet-hosting.md) |
| Seed, rotate or add a secret | [Secrets](secrets/README.md) |
| Find a script | [Scripts](scripts/README.md) |
| Find or add a Terraform module | [Modules](modules/README.md) |

## Layout

```text
iac/
  accounts/          one root per AWS account: zones, DNSSEC, CI roles (workstation only)
    dev/ staging/ prod/
  zkmoney-app/       the app tier root (thin: one module call + per-tier ternaries)
  oxide-periphery/   the periphery root, one state per wallet target
  modules/
    app-tier/        what a tier is; its private submodules live in app-tier/modules/
    lib/             generic single-purpose building blocks
  scripts/           operator scripts (tf.sh, secrets, RDS bootstrap, KMS helpers)
  secrets/           manifest.json: every SSM secret and variable per tier
  docs/              runbooks
```

## Rules of the road

- **Secrets never enter Terraform state.** Terraform only computes SSM paths and IAM grants. Values are written by [`seed-secrets.sh`](secrets/README.md) and `rds-bootstrap.sh`.
- **Account roots are never applied by CI.** They hold the CI roles themselves, so no CI job can widen its own permissions. A change that widens a CI role must be applied by hand before the PR that needs it merges, or that PR's CI job fails with `AccessDenied`.
- **Images are immutable.** ECR repos reject overwritten tags. CI tags images `<service>-<full git sha>` and rolls them; Terraform reads the running image back (`*_track_deployed_image = true`) so an apply never reverts a deploy.
- **The app tier plans prod only inside its release.** Account roots, apex, and static-sites are operated locally. Pull requests plan staging only. Prod differs from staging only in the `environment` ternaries, so review those carefully.
- **Every `iac/**` change needs a CODEOWNERS review.** CI runs `terraform fmt -check` on every root and `validate` on all but `accounts/prod` for every PR that touches `iac/`; `accounts/prod` is fmt-only until CI can read the private Sentinel module it uses.
- **Providers come only from the committed locks.** Each root commits a `.terraform.lock.hcl`, and every scripted `init` runs with `-lockfile=readonly`, so a newly published provider build cannot reach a credentialed apply without a PR. Move versions with [`lock-providers.sh`](scripts/README.md#lock-providerssh).

## Known gaps

- The `dev.zk.money` NS delegation is not in `accounts/prod/dns.tf`; it is managed outside Terraform.
- No workflow runs an HTTP health check after a deploy. Check `/health` by hand ([Operations](docs/operations.md#check-a-tier-is-healthy)).
- Alarms notify only on prod. Dev and staging alarms evaluate but have no action.

<!-- Plan check after the zkmoney rename. Do not merge. -->

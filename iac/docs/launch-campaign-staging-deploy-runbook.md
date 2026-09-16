# Staging runbook

## Automated facts rollout

Relevant pushes to `next` run the ordered campaign deployment: infrastructure with the facts schedule paused, Lambda updates, migrations, dedicated-worker dry-run readiness, then Terraform-owned activation and schedule verification. The manual infrastructure workflow uses the same sequence. `pnpm deploy:backend staging` follows this order locally and requires apply permissions. Any failure after provisioning leaves scheduling paused, with missing-success monitoring retained after the first activation; rerun deployment after fixing the cause. Existing PostHog SSM settings are read in the worker's explicit `FACTS_SSM_REGION`; do not copy them into the campaign secret or create a console schedule. See [facts forwarding](../launch-campaign/README.md#facts-forwarding) and [live verification](../../docs/analytics/campaign-dashboards.md#rollout-verification-and-recovery). The remaining sections cover underlying account, database, and service bootstrap operations.

Day-to-day operation and one-time bring-up of the staging launch campaign (AWS account 482881544723, profile `zkmoney-staging`). Commands resolve resource ids live from the Terraform outputs (`./iac/scripts/tf.sh staging launch-campaign output`), so they stay valid when a resource gets recreated.

Local prerequisites: `terraform` (>= 1.10), AWS CLI, Node >= 22.13 (the campaign package's floor; the facts helpers run on its built-in TypeScript), `zip`, `psql`, `jq`, and the SSM [Session Manager plugin](https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager-working-with-install-plugin.html) (`brew install --cask session-manager-plugin`). Sessions start with `aws sso login --sso-session obsidion` (profile setup in bring-up step 1). The AWS-touching `pnpm` helpers derive `AWS_PROFILE=zkmoney-<env>` from their environment argument, so ambient credentials can never target the wrong account; an exported `AWS_PROFILE` or injected key pair still overrides.

## Day-to-day

CI applies infrastructure, deploys code, runs migrations and publishes the site on relevant pushes to `next` through `deploy-launch-campaign.yml`. The infrastructure job uses the environment's `AWS_DEPLOY_ROLE_ARN` and passes the Terraform `ci_deploy_role_arn` output to the backend job; no separate backend role secret is required. Secret values remain operator-managed. The manual commands, from `packages/launch-campaign-web`:

- **Backend code**: `pnpm deploy:backend staging` builds all three bundles, applies infrastructure with scheduling paused, updates the API, push worker, facts worker and origin authorizer, runs migrations, checks readiness and activates the schedule. `pnpm db:migrate:aws staging` reruns migrations alone.
- **Front end**: `pnpm build:frontend staging` then `pnpm publish:frontend staging` builds with the GitHub environment's variables and publishes the canonical AWS site.
- **Secrets**: edit `.env.secrets.staging`, then `pnpm secrets:push staging` (fills API/worker secrets and waits for API, authorizer and worker configuration updates).
- **Infra changes**: build the bundles (`pnpm build:api-lambda && pnpm build:push-lambda && pnpm build:facts-lambda`; Terraform still hashes the zips at plan time), then from the repo root `./iac/scripts/tf.sh staging launch-campaign apply`. The apply will not deploy that code — the functions `ignore_changes` on their zip attrs, so code-only changes go through `pnpm deploy:backend staging`.
- **API logs**: `AWS_PROFILE=zkmoney-staging aws logs tail /aws/lambda/launch-campaign-api-staging --since 15m --follow`
- **Ad-hoc psql**: `pnpm db:tunnel staging` opens the bastion tunnel (leave it running), then psql against `127.0.0.1:15432`.

## Bring-up (one-time)

Commands run from the repo root.

### 1. AWS SSO profiles

Either run `aws configure sso` interactively or put this in `~/.aws/config`, then confirm with `aws sts get-caller-identity --profile zkmoney-staging`. Prod will follow the same pattern with account 478111025638:

<details>
<summary><code>~/.aws/config</code></summary>

```ini
[profile zkmoney-dev]
sso_session = obsidion
sso_account_id = 537528034684
sso_role_name = AdministratorAccess
region = eu-west-2

[profile zkmoney-staging]
sso_session = obsidion
sso_account_id = 482881544723
sso_role_name = AdministratorAccess
region = us-east-1

[sso-session obsidion]
sso_start_url = https://ssoins-82598d979aece739.portal.ap-southeast-2.app.aws
sso_region = ap-southeast-2
sso_registration_scopes = sso:account:access
```

</details>

### 2. Terraform inits

```sh
./iac/scripts/tf.sh staging launch-campaign init
```

### 3. The zone

Staging's zone belongs to `iac/accounts/staging`, applied first from its own directory (see its README). The campaign root creates its certificates and records in it by name; certificates validate on their own within minutes of the campaign apply (its CAA records are what allow ACM under the Vercel CNAME).

### 4. Campaign root

Build the Lambda bundles, then create the baseline in direct mode (API + custom domain + CDN + queue + worker + VPC/RDS/bastion). The explicit Proxy flags are required only for fresh bring-up; ordinary applies use staging's already-cut-over defaults. A fresh bring-up takes 10-15 minutes, RDS and CloudFront dominate:

```sh
cd packages/launch-campaign-web && pnpm build:api-lambda && pnpm build:push-lambda && cd ../..
./iac/scripts/tf.sh staging launch-campaign apply -var rds_proxy_enabled=false -var database_connection_mode=direct
```

### 5. Database app role via the bastion

Open the tunnel and leave it running (`TargetNotConnected` right after the apply means the fresh instance is still registering with SSM; wait a minute). `pnpm db:tunnel staging` from `packages/launch-campaign-web` is the equivalent helper:

```sh
AWS_PROFILE=zkmoney-staging aws ssm start-session \
  --target "$(./iac/scripts/tf.sh staging launch-campaign output -raw bastion_instance_id)" \
  --document-name AWS-StartPortForwardingSessionToRemoteHost \
  --parameters "host=$(./iac/scripts/tf.sh staging launch-campaign output -raw rds_address),portNumber=5432,localPortNumber=15432"
```

In a second terminal, create the static app role as the master user:

```sh
APP_PW="$(openssl rand -base64 24 | tr -d '/+=')"
MASTER_PW="$(AWS_PROFILE=zkmoney-staging aws secretsmanager get-secret-value \
  --secret-id "$(./iac/scripts/tf.sh staging launch-campaign output -raw rds_master_secret_arn)" \
  --query SecretString --output text | jq -r .password)"
PGPASSWORD="$MASTER_PW" psql "host=127.0.0.1 port=15432 user=campaign_admin dbname=launch_campaign sslmode=require" <<SQL
CREATE ROLE campaign_app LOGIN PASSWORD '$APP_PW';
GRANT ALL ON DATABASE launch_campaign TO campaign_app;
GRANT ALL ON SCHEMA public TO campaign_app;
SQL
echo "DATABASE_URL=postgres://campaign_app:$APP_PW@$(./iac/scripts/tf.sh staging launch-campaign output -raw rds_address):5432/launch_campaign?sslmode=no-verify"
```

**Put the echoed `DATABASE_URL=` line into `.env.secrets.staging`** alongside the rest of the staging secrets (key list: the README's API-secret section; the basic-auth value lives in CloudFront KVS, not the API secret).

### 6. Secrets, migrations, front end

Configure the staging GitHub environment and CloudFront KVS as described in the [AWS front-end README](../launch-campaign/README.md#the-aws-front-end). Populate the API secret including `CAMPAIGN_ORIGIN_SECRET`, and set the matching KVS `origin-secret`; credentials belong on the edge, not in the browser build. Then, from `packages/launch-campaign-web`:

```sh
pnpm secrets:push staging
pnpm db:migrate:aws staging
pnpm build:frontend staging
pnpm publish:frontend staging
```

Migrations answer `{"applied":[...]}` with the migration filenames; a second run returning `{"applied":[]}` confirms the app role and connection are solid.

### 7. Smoke test

Open https://launch.staging.zk.money (expect the basic-auth gate), complete a Sign in with X round trip, and check the invite card URL points at https://cdn.launch.staging.zk.money. If anything misbehaves, tail the API logs (day-to-day above).

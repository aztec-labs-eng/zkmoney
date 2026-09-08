# Staging runbook

Day-to-day operation and one-time bring-up of the staging launch campaign (AWS account 482881544723, profile `zkmoney-staging`). Commands resolve resource ids live from the Terraform outputs (`./iac/scripts/tf.sh staging launch-campaign output`), so they stay valid when a resource gets recreated.

Local prerequisites: `psql`, `jq`, and the SSM [Session Manager plugin](https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager-working-with-install-plugin.html) (`brew install --cask session-manager-plugin`). Sessions start with `aws sso login --sso-session obsidion` (profile setup in bring-up step 1). The AWS-touching `pnpm` helpers derive `AWS_PROFILE=zkmoney-<env>` from their environment argument, so ambient credentials can never target the wrong account; an exported `AWS_PROFILE` or injected key pair still overrides.

## Day-to-day

CI deploys code, runs migrations and publishes the site on relevant pushes to `next` (`deploy-launch-campaign.yml`; needs `AWS_LAUNCH_CAMPAIGN_DEPLOY_ROLE_STAGING` pointed at `ci_deploy_role_arn`). Secrets and infrastructure remain operator-managed. The manual commands, from `packages/launch-campaign-web`:

- **Backend code**: `pnpm deploy:backend staging` builds both bundles, updates the API, push worker and origin authorizer, and runs migrations. `pnpm db:migrate:aws staging` reruns migrations alone.
- **Front end**: `pnpm build:frontend staging` then `pnpm publish:frontend staging` builds with the GitHub environment's variables and publishes the canonical AWS site.
- **Secrets**: edit `.env.secrets.staging`, then `pnpm secrets:push staging` (fills API/worker secrets and waits for API, authorizer and worker configuration updates). Origin-stamp changes require [overlap and gateway cache resets](../launch-campaign/waf-rollout.md#origin-secret-rotation).
- **Infra changes**: build the bundles (`pnpm build:api-lambda && pnpm build:push-lambda`; Terraform reads the zips), then from the repo root `./iac/scripts/tf.sh staging launch-campaign apply`.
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

For an existing environment, complete the [WAF/origin preflight](../launch-campaign/waf-rollout.md#before-deploying-enforcement) before applying. WAF starts in count mode, but the origin authorizer enforces on apply; enabling WAF blocking is a later, environment-specific decision.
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

Run the [WAF/origin smoke and rotation checks](../launch-campaign/waf-rollout.md#staging-deployment-and-smoke-checks): missing stamps reject without a Lambda invocation, wrong stamps without an API invocation, and disabled execute-api returns 403. Exercise real large proofs, invite links, AWS previews and wallet-origin admission before enabling WAF blocking.
Open https://launch.staging.zk.money (expect the basic-auth gate), complete a Sign in with X round trip, and check the invite card URL points at https://cdn.launch.staging.zk.money. If anything misbehaves, tail the API logs (day-to-day above).

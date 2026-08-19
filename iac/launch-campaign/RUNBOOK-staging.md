# Staging runbook

Day-to-day operation and one-time bring-up of the staging launch campaign (AWS account 482881544723, profile `zkmoney-staging`). Commands resolve resource ids live from the Terraform outputs (`./iac/scripts/tf.sh staging launch-campaign output`), so they stay valid when a resource gets recreated.

Local prerequisites: `psql`, `jq`, and the SSM [Session Manager plugin](https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager-working-with-install-plugin.html) (`brew install --cask session-manager-plugin`). Sessions start with `aws sso login --sso-session obsidion` (profile setup in bring-up step 1). The AWS-touching `pnpm` helpers derive `AWS_PROFILE=zkmoney-<env>` from their environment argument, so ambient credentials can never target the wrong account; an exported `AWS_PROFILE` or injected key pair still overrides.

## Day-to-day

CI does all of this on every push to `next` that touches the campaign paths (`deploy-launch-campaign.yml`; needs the `AWS_LAUNCH_CAMPAIGN_DEPLOY_ROLE_STAGING` repo secret pointed at the `ci_deploy_role_arn` output). The manual equivalents, from `packages/launch-campaign-web`:

- **Backend code**: `pnpm deploy:backend staging` builds both bundles, updates both Lambdas, and runs the migrations. `pnpm db:migrate:aws staging` reruns migrations alone.
- **Front end**: `pnpm deploy:frontend staging` pulls the staging env, builds, deploys `--prebuilt --target=staging`, and aliases the deployment to launch.staging.zk.money.
- **Secrets**: edit `.env.secrets.staging`, then `pnpm secrets:push staging` (fills the API and push-worker secrets and recycles both Lambdas).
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
region = eu-west-2

[sso-session obsidion]
sso_start_url = https://ssoins-82598d979aece739.portal.ap-southeast-2.app.aws
sso_region = ap-southeast-2
sso_registration_scopes = sso:account:access
```

</details>

### 2. Terraform inits

```sh
./iac/scripts/tf.sh staging dns init
./iac/scripts/tf.sh staging launch-campaign init
```

### 3. DNS root

Staging's zone pre-dates Terraform, so a fresh state adopts it by import first (the `TF_VAR` opt-outs dodge the unknown-cert `for_each`; already done for the current state, so re-runs skip straight to the apply):

```sh
TF_VAR_launch_api_domain="" TF_VAR_launch_cdn_domain="" ./iac/scripts/tf.sh staging dns import aws_route53_zone.env \
  "$(AWS_PROFILE=zkmoney-staging aws route53 list-hosted-zones-by-name \
      --dns-name staging.zk.money --query 'HostedZones[0].Id' --output text | sed 's|/hostedzone/||')"

./iac/scripts/tf.sh staging dns apply
```

Certificates validate on their own within minutes (the CAA records the apply creates are what allow ACM under the Vercel CNAME).

### 4. Campaign root

Build the Lambda bundles, then everything in one apply with no flags (API + custom domain + CDN + queue + worker + VPC/RDS/bastion). A fresh bring-up takes 10-15 minutes, RDS and CloudFront dominate:

```sh
cd packages/launch-campaign-web && pnpm build:api-lambda && pnpm build:push-lambda && cd ../..
./iac/scripts/tf.sh staging launch-campaign apply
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

**Put the echoed `DATABASE_URL=` line into `.env.secrets.staging`** alongside the rest of the staging secrets (key list: the README's API-secret section; the basic auth pair lives only in the Vercel staging env, the API ignores it).

### 6. Secrets, migrations, front end

One-time Vercel setup first: the staging custom environment needs `CAMPAIGN_API_ORIGIN=https://api.launch.staging.zk.money`, `BASIC_AUTH_USER`/`BASIC_AUTH_PASS`, and `VITE_ENABLE_DEV_TOOLS=true` (`vercel env ls staging` to check). Then, from `packages/launch-campaign-web`:

```sh
pnpm secrets:push staging
pnpm db:migrate:aws staging
pnpm deploy:frontend staging
```

Migrations answer `{"applied":[...]}` with the migration filenames; a second run returning `{"applied":[]}` confirms the app role and connection are solid.

### 7. Smoke test

Open https://launch.staging.zk.money (expect the basic-auth gate), complete a Sign in with X round trip, and check the invite card URL points at https://cdn.launch.staging.zk.money. If anything misbehaves, tail the API logs (day-to-day above).

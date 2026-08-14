# Staging runbook

End-to-end bring-up and redeploy for the staging launch campaign (AWS account 482881544723, profile `zkmoney-staging`). The concrete ids below are current as of August 2026; if a resource gets recreated, recover them from `./iac/scripts/tf.sh staging launch-campaign output` (`bastion_instance_id`, `rds_address`, `rds_master_secret_arn`).

Local prerequisites: `psql`, `jq`, and the SSM [Session Manager plugin](https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager-working-with-install-plugin.html) (`brew install --cask session-manager-plugin`).

All commands run from the repo root unless noted.

## 1. AWS SSO profiles (one-time machine setup)

Everything below assumes the `zkmoney-<env>` SSO profiles and the shared `obsidion` sso-session. Either run `aws configure sso` interactively or put this in `~/.aws/config` (prod will follow the same pattern with account 478111025638):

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

Confirm access:

```sh
aws sts get-caller-identity --profile zkmoney-dev
aws sts get-caller-identity --profile zkmoney-staging
```

## 2. Fresh session + fresh bundles

```sh
aws sso login --sso-session obsidion
cd packages/launch-campaign-web && pnpm build:api-lambda && pnpm build:push-lambda && cd ../..
```

## 3. Terraform inits (one-time; per-env data dirs sit side by side with dev's)

```sh
./iac/scripts/tf.sh staging dns init
./iac/scripts/tf.sh staging launch-campaign init
```

## 4. DNS root (one-time import, then apply)

Staging's zone pre-dates Terraform, so a fresh state adopts it by import first (the `TF_VAR` opt-outs dodge the unknown-cert `for_each`; already done for the current state, skip straight to apply on re-runs):

```sh
TF_VAR_launch_api_domain="" TF_VAR_launch_cdn_domain="" ./iac/scripts/tf.sh staging dns import aws_route53_zone.env \
  "$(AWS_PROFILE=zkmoney-staging aws route53 list-hosted-zones-by-name \
      --dns-name staging.zk.money --query 'HostedZones[0].Id' --output text | sed 's|/hostedzone/||')"

./iac/scripts/tf.sh staging dns apply
```

Certificates validate on their own within minutes (the CAA records the apply creates are what allow ACM under the Vercel CNAME).

## 5. Campaign root

Everything in one apply with no flags (API + custom domain + CDN + queue + worker + VPC/RDS/bastion). A fresh bring-up takes 10-15 minutes, RDS and CloudFront dominate; re-applies (e.g. an API code redeploy after rebuilding the zip) are fast:

```sh
./iac/scripts/tf.sh staging launch-campaign apply
```

## 6. Database bring-up via the bastion (first time only)

Open the tunnel and leave it running:

```sh
AWS_PROFILE=zkmoney-staging aws ssm start-session \
  --target i-0ab1945643564aa04 \
  --document-name AWS-StartPortForwardingSessionToRemoteHost \
  --parameters "host=launch-campaign-staging.cn8kq0wyyyz2.eu-west-2.rds.amazonaws.com,portNumber=5432,localPortNumber=15432"
```

(`TargetNotConnected` right after the apply means the fresh instance is still registering with SSM; wait a minute. The same tunnel serves any later ad-hoc psql.)

In a second terminal, create the static app role as the master user (the secret-id single quotes matter, the ARN contains `!`):

```sh
APP_PW="$(openssl rand -base64 24 | tr -d '/+=')"
MASTER_PW="$(AWS_PROFILE=zkmoney-staging aws secretsmanager get-secret-value \
  --secret-id 'arn:aws:secretsmanager:eu-west-2:482881544723:secret:rds!db-c5c8e9d5-1755-4589-b9fe-925fa7fbec7a-LJ6qs1' \
  --query SecretString --output text | jq -r .password)"
PGPASSWORD="$MASTER_PW" psql "host=127.0.0.1 port=15432 user=campaign_admin dbname=launch_campaign sslmode=require" <<SQL
CREATE ROLE campaign_app LOGIN PASSWORD '$APP_PW';
GRANT ALL ON DATABASE launch_campaign TO campaign_app;
GRANT ALL ON SCHEMA public TO campaign_app;
SQL
echo "DATABASE_URL=postgres://campaign_app:$APP_PW@launch-campaign-staging.cn8kq0wyyyz2.eu-west-2.rds.amazonaws.com:5432/launch_campaign?sslmode=no-verify"
```

**Put the echoed `DATABASE_URL=` line into `.env.secrets.staging`** alongside the rest of the staging secrets (key list: the README's API-secret section; `BASIC_AUTH_USER`/`BASIC_AUTH_PASS` must match the Vercel staging env or the two gates drift).

## 7. Push secrets to Secrets Manager

```sh
cd packages/launch-campaign-web
AWS_PROFILE=zkmoney-staging pnpm secrets:push staging
cd -
```

Fills both the API and push-worker secrets and recycles both Lambdas. Re-run after any secret change.

## 8. Run migrations (via the Lambda, which has DB access)

```sh
cd packages/launch-campaign-web && pnpm db:migrate:aws staging && cd -
```

Expect `{"applied":[...]}` with the migration filenames; a second run returning `{"applied":[]}` confirms the app role and connection are solid. Re-run after any deploy that ships new migration files.

## 9. Build and deploy the web app to Vercel

One-time: the Vercel staging custom environment needs `CAMPAIGN_API_ORIGIN=https://api.launch.staging.zk.money`, `BASIC_AUTH_USER`/`BASIC_AUTH_PASS`, and `VITE_ENABLE_DEV_TOOLS=true` (`vercel env ls staging` to check). Then:

```sh
cd packages/launch-campaign-web
pnpm deploy:staging
cd -
```

Pulls the staging env, builds, deploys `--prebuilt --target=staging`, and aliases the deployment to `launch.staging.zk.money`.

After the branch is merged, this whole step (plus Lambda code + migrations) runs from CI on every push to `next` that touches the campaign paths (`deploy-launch-campaign.yml`; needs the `AWS_LAUNCH_CAMPAIGN_DEPLOY_ROLE_STAGING` repo secret pointed at the `ci_deploy_role_arn` output). The manual command remains the escape hatch.

## 10. Smoke test

Open https://launch.staging.zk.money (expect the basic-auth gate), complete a Sign in with X round trip, and check the invite card URL points at https://cdn.launch.staging.zk.money. API logs, if anything misbehaves:

```sh
AWS_PROFILE=zkmoney-staging aws logs tail /aws/lambda/launch-campaign-api-staging --since 15m --follow
```

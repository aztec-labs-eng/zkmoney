# Launch campaign RDS Proxy rollout

This runbook introduces RDS Proxy between the launch-campaign Lambdas and Postgres. It rolls through staging first, preserves the direct connection for immediate rollback, and never stores the `campaign_app` password in Terraform state.

## Architecture

The API and push-worker Lambdas connect to the proxy using short-lived IAM authentication tokens and verified TLS. RDS Proxy connects to Postgres using the existing `campaign_app` password from its dedicated Secrets Manager secret. Database IAM authentication stays disabled, so the database role needs no change.

The API and worker each keep a maximum of two `pg` clients per warm Lambda environment. RDS Proxy limits database usage to 90 percent of available connections, retains 45 percent idle capacity, and abandons a borrow after five seconds.

`DATABASE_CONNECTION_MODE` is the traffic switch. `direct` or an unset value keeps `DATABASE_URL`; `rds-proxy-iam` selects the Terraform-injected proxy endpoint. Terraform cannot accidentally switch application traffic.

## Prerequisites

- Start with staging.
- Confirm `.env.secrets.staging` contains the current direct `DATABASE_URL`.
- Confirm the URL uses `campaign_app` and the staging RDS endpoint.
- Choose an SNS topic ARN for alarm notifications, if available.
- Build both Lambda bundles before every infrastructure apply.

## Phase 1: create the credential container

The default `rds_proxy_enabled=false` creates only the empty proxy-auth secret. This makes the first apply safe because RDS Proxy refuses a secret without credentials.

```sh
cd packages/launch-campaign-web
pnpm build:api-lambda
pnpm build:push-lambda
cd ../..
./iac/scripts/tf.sh staging launch-campaign apply
```

Copy the existing app credentials into the dedicated secret. The helper validates the AWS account profile, RDS hostname, database, port, and username. It never prints the password and is idempotent.

```sh
cd packages/launch-campaign-web
pnpm db-proxy:bootstrap staging
cd ../..
```

## Phase 2: provision without moving traffic

Enable the proxy and keep this flag on every later apply. Supply the SNS topic variable when notification delivery is available; the alarms and dashboard are created either way.

```sh
cd packages/launch-campaign-web
pnpm build:api-lambda
pnpm build:push-lambda
cd ../..
./iac/scripts/tf.sh staging launch-campaign apply \
  -var rds_proxy_enabled=true \
  -var rds_proxy_alarm_sns_topic_arn=arn:aws:sns:eu-west-2:482881544723:YOUR_TOPIC_NAME
```

Without an SNS topic, omit the second variable. Record the chosen variables in the operator deployment configuration before another apply.

Confirm the proxy target is healthy before cutover:

```sh
AWS_PROFILE=zkmoney-staging aws rds describe-db-proxy-targets \
  --region eu-west-2 \
  --db-proxy-name launch-campaign-staging \
  --query 'Targets[*].{State:TargetHealth.State,Reason:TargetHealth.Reason,Description:TargetHealth.Description}'
```

Proceed only when the target state is `AVAILABLE`. Confirm both Lambdas contain the proxy endpoint variables and `NODE_EXTRA_CA_CERTS=/var/runtime/ca-cert.pem`.

## Phase 3: staging cutover

Add this line to `.env.secrets.staging` without removing `DATABASE_URL`:

```dotenv
DATABASE_CONNECTION_MODE=rds-proxy-iam
```

Push the secrets. This recycles both Lambda environments, so new cold starts use the proxy.

```sh
cd packages/launch-campaign-web
pnpm secrets:push staging
pnpm db:migrate:aws staging
```

Run the staging smoke test: API health, sign-in, admission lookup, invite creation, and one push delivery. Migrations use the proxy; their session advisory lock safely pins one backend connection during the run.

Watch these CloudWatch alarms and the `launch-campaign-db-proxy-staging` dashboard:

- Target availability remains healthy.
- Client authentication failures remain zero.
- Non-TLS client connections remain zero.
- Database connection setup failures remain zero.
- Borrow latency stays below one second.
- Connection saturation stays below 80 percent.
- Sustained session pinning remains below three connections.

Soak staging for at least 24 hours and include a representative push broadcast before production.

## Rollback

Rollback does not require Terraform. Set `DATABASE_CONNECTION_MODE=direct` in the environment's secrets file, push secrets, and verify both Lambdas recycle. The existing `DATABASE_URL` and direct security-group rule remain usable throughout PR1.

```sh
cd packages/launch-campaign-web
pnpm secrets:push staging
```

Leave the proxy provisioned while investigating. Disabling `rds_proxy_enabled` is not the incident rollback mechanism; deletion protection blocks accidental proxy or credential-secret destruction.

## Production

Repeat every phase with `prod`, profile `zkmoney-prod`, and account `478111025638`. Do not reuse staging's SNS ARN. Cut production only after staging's soak and alarm review complete.

## Credential rotation

Rotate `campaign_app` in Postgres and update the direct `DATABASE_URL` together. Then run `pnpm db-proxy:bootstrap <env>` to synchronize the proxy secret. Existing proxy database connections drain naturally; force a Lambda recycle only when changing connection mode or application secret values.

## PR2 hardening

After both environments soak successfully, remove `aws_security_group_rule.rds_from_lambda`, remove password-bearing `DATABASE_URL` from both Lambda secrets, and make the proxy the default. Keep bastion-to-RDS access for operators.

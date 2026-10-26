---
title: Operations cookbook
---

# Operations cookbook

Copy-paste recipes for running a live app tier: health checks, logs, database access, rollbacks,
secrets and access gates. For one service's specifics see [service runbooks](services.md).

## Before you start

Log in, then set the tier once per shell. Every snippet below uses these variables.

```sh
aws sso login --sso-session obsidion
export ENV=staging                       # dev | staging | prod
export AWS_PROFILE=zkmoney-$ENV
export AWS_REGION=eu-west-2
export ZONE=$([ "$ENV" = prod ] && echo zk.money || echo "$ENV.zk.money")
export CLUSTER=obsidion-$ENV-cluster
aws sts get-caller-identity --query Account --output text   # must match the tier's account
```

| Name pattern   | Example (staging)                                                                      |
| -------------- | -------------------------------------------------------------------------------------- |
| ECS service    | `obsidion-staging-account-service`, `obsidion-staging-zkmoney-api`                     |
| Scheduled task | `obsidion-staging-oidc-jwk-cron`                                                       |
| Log group      | `/ecs/obsidion-staging-<service>`, `/aws/lambda/obsidion-staging-web-wallet-svc-proxy` |
| RDS instance   | `obsidion-staging-db`                                                                  |
| SSM secrets    | `/obsidion/staging/<service>/<KEY>`                                                    |
| SSM facts      | `/obsidion/staging/facts/<key>`                                                        |
| Dashboard      | `obsidion-staging-operations`                                                          |

Look up any published resource name with the facts helper or a Terraform output:

```sh
.github/scripts/read-ssm-facts.sh $ENV web-wallet/bucket config-service/distribution-id
iac/scripts/tf.sh $ENV zkmoney-app output                # all outputs
```

## Check a tier is healthy

```sh
for host in account api; do
  printf '%-10s ' "$host"; curl -sS -o /dev/null -w '%{http_code}\n' "https://$host.$ZONE/health"
done
curl -sS "https://cdn.$ZONE/profiles/v5/current.json" | jq '{profileId, current}'
aws ecs describe-services --region $AWS_REGION --cluster $CLUSTER \
  --services obsidion-$ENV-account-service obsidion-$ENV-zkmoney-api \
  --query 'services[].{name:serviceName,running:runningCount,desired:desiredCount,rollout:deployments[0].rolloutState}' \
  --output table
```

- `/health` returns 200 only after the service loaded its profile and secrets. zkmoney-api's check
  also queries Postgres.
- Open the CloudWatch dashboard `obsidion-<env>-operations` for requests, latency, database load,
  WAF blocks and the JWK schedule.
- List firing alarms:
  `aws cloudwatch describe-alarms --region $AWS_REGION --state-value ALARM --alarm-name-prefix obsidion-$ENV --query 'MetricAlarms[].AlarmName'`.
  Edge alarms are in `us-east-1`.

## Read logs

```sh
aws logs tail /ecs/obsidion-$ENV-account-service --region $AWS_REGION --follow
aws logs tail /ecs/obsidion-$ENV-zkmoney-api --region $AWS_REGION --since 1h --filter-pattern '"error"'
aws logs tail /ecs/obsidion-$ENV-oidc-jwk-cron --region $AWS_REGION --since 3h
aws logs tail /aws/lambda/obsidion-$ENV-web-wallet-svc-proxy --region $AWS_REGION --since 30m
```

WAF logs are in `us-east-1`: `aws-waf-logs-obsidion-<env>-cloudfront` (account and api) and
`aws-waf-logs-obsidion-<env>-web-wallet`. Credentials and keys are redacted. Logs are kept 30 days
(backend WAF on dev and staging: 7 days).

## Open a database tunnel

RDS has no public address. Forward a local port through the bastion with SSM, then connect as the
service's own login.

1. Start the tunnel and leave it running:

   ```sh
   BASTION=$(iac/scripts/tf.sh $ENV zkmoney-app output -raw bastion_instance_id)
   RDS=$(iac/scripts/tf.sh $ENV zkmoney-app output -raw rds_endpoint | cut -d: -f1)
   aws ssm start-session --region $AWS_REGION --target "$BASTION" \
     --document-name AWS-StartPortForwardingSessionToRemoteHost \
     --parameters "{\"host\":[\"$RDS\"],\"portNumber\":[\"5432\"],\"localPortNumber\":[\"15432\"]}"
   ```

2. In a second shell, read the service's `DATABASE_URL` and point it at the tunnel:

   ```sh
   SERVICE=account-service                  # or zkmoney-api
   DB=$(aws ssm get-parameter --region $AWS_REGION --with-decryption \
     --name /obsidion/$ENV/$SERVICE/DATABASE_URL --query Parameter.Value --output text)
   export DATABASE_URL=$(echo "$DB" | sed -E 's#@[^/]+/#@localhost:15432/#')
   psql "${DATABASE_URL/sslmode=no-verify/sslmode=require}"
   ```

The stored URL ends in `?sslmode=no-verify`, which the services' Node client understands but `psql`
does not, so the `psql` line swaps it for `sslmode=require`. Keep `DATABASE_URL` as is for the
migration commands below. Either way the certificate is not checked against the host: through a
tunnel the host is `localhost`, which the RDS certificate does not match.

`TargetNotConnected` right after an apply means the bastion is still registering with SSM. Wait a
minute.

For a shell on the bastion itself (it has `psql` and `jq`):
`aws ssm start-session --region $AWS_REGION --target "$BASTION"`.

## Re-roll a service

Services read SSM secrets and the config profile once, at boot. After changing either, start fresh
tasks:

```sh
SERVICE=account-service                    # or zkmoney-api
aws ecs update-service --region $AWS_REGION --cluster $CLUSTER \
  --service obsidion-$ENV-$SERVICE --force-new-deployment >/dev/null
aws ecs wait services-stable --region $AWS_REGION --cluster $CLUSTER --services obsidion-$ENV-$SERVICE
```

The JWK cron needs no re-roll: every hourly run is a new task. The svc proxy Lambda caches its SSM
bundle for 5 minutes.

## Roll back a service

A deploy that fails health checks rolls back by itself (ECS deployment circuit breaker). To go back
to an older version on purpose:

```sh
SERVICE=account-service
aws ecs list-task-definitions --region $AWS_REGION --family-prefix obsidion-$ENV-$SERVICE \
  --sort DESC --max-items 5 --query 'taskDefinitionArns'
aws ecs update-service --region $AWS_REGION --cluster $CLUSTER \
  --service obsidion-$ENV-$SERVICE --task-definition obsidion-$ENV-$SERVICE:<revision>
aws ecs wait services-stable --region $AWS_REGION --cluster $CLUSTER --services obsidion-$ENV-$SERVICE
```

> [!NOTE] A rollback does not undo database migrations. Migrations are written to be additive; check
> the service's `src/db/migrations/` before rolling back across one.

The next roll from CI replaces this revision. To keep it, fix forward and redeploy.

## Roll back the config profile

Every published profile is kept as `profiles/v5/<version>.json`. `current.json` is a copy of the
live one. Rolling back means copying an older version over it.

```sh
BUCKET=$(.github/scripts/read-ssm-facts.sh $ENV config-service/bucket)
DIST=$(.github/scripts/read-ssm-facts.sh $ENV config-service/distribution-id)
aws s3 ls "s3://$BUCKET/profiles/v5/"                         # pick the previous version
aws s3 cp "s3://$BUCKET/profiles/v5/<version>.json" "s3://$BUCKET/profiles/v5/current.json" \
  --cache-control "max-age=60, must-revalidate" --content-type application/json --metadata-directive REPLACE
aws cloudfront create-invalidation --distribution-id "$DIST" --paths /profiles/v5/current.json
```

Then [re-roll account-service](#re-roll-a-service). The JWK cron picks the change up on its next
run; wallets on their next load.

## Roll back the wallet

The wallet bucket is versioned and old hashed assets are never deleted, so restoring the three HTML
entry pages restores the whole app.

- **Easiest:** re-run the publish at the last good commit (`Deploy zkMoney` with only `web_wallet`,
  or `CD — Web Wallet` on staging).
- **Fast, by hand:** restore the previous versions of `index.html`, `link.html`, `request.html` and
  `pay.html`, then invalidate `/`, `/index.html`, `/link`, `/link.html`, `/request`,
  `/request.html`, `/pay/*`, `/pay.html`. See
  [Web wallet hosting](web-wallet-hosting.md#roll-back-a-release).

## Show the maintenance page

Swaps the wallet's live HTML for a static notice page, and back: `under-load` (the default) or
`maintenance` (planned downtime). Pages that are open reload every 60 seconds, so they come back by
themselves after `off`.

Run it from Actions as **Web Wallet Maintenance** (target, `on`/`off`, page, and an optional end
time `YYYY-MM-DD HH:MM` in UTC that the maintenance page shows as "Back around …" in the visitor's
local time until it passes; the under-load page refuses one), dispatched from `next` for staging and prod or from any branch for dev. A prod run waits for a reviewer on the `maintenance-production` environment, then uses
the prod admin role; dev and staging run in their deploy environments. It shares the wallet publish mutex, so it queues
behind a publish instead of racing it.

Or by hand, with that tier's AWS credentials. Do not run it by hand while a wallet publish is
running:

```sh
.github/scripts/web-wallet-maintenance.sh $ENV on maintenance "2026-10-26 13:00"
.github/scripts/web-wallet-maintenance.sh $ENV off
```

The v5 wallet also freezes itself at 2026-10-26 07:30 UTC, 30 minutes before the v6 payload, with or
without this swap. Open tabs reload within 15 seconds, and every later load of a v5 build shows this
maintenance page, back around 13:00 UTC. The times are `FREEZE_AT` and `WINDOW_ENDS` in
`packages/web-wallet/src/upgradeFreeze.ts`. A release that changes them is the only way to move or
lift the freeze.

## Open or close the basic-auth gate

The wallet and its previews can sit behind HTTP basic auth. The gate is a key in a CloudFront
KeyValueStore, so changing it needs no deploy.

| Host                                                 | KeyValueStore (in `us-east-1`)                   | Key                  |
| ---------------------------------------------------- | ------------------------------------------------ | -------------------- |
| `wallet.<zone>` and staging `wallet-pr-<n>` previews | `obsidion-<env>-web-wallet-auth`                 | `basic-auth`         |
| `*.preview.zk.money` (staging account)               | `obsidion-staging-web-wallet-prod-previews-auth` | `preview-basic-auth` |

With the key present, the site asks for credentials. With it absent, the site is public.

```sh
KVS_ARN=$(aws cloudfront describe-key-value-store --name obsidion-$ENV-web-wallet-auth \
  --query KeyValueStore.ARN --output text)
etag() { aws cloudfront-keyvaluestore describe-key-value-store --region us-east-1 \
  --kvs-arn "$KVS_ARN" --query ETag --output text; }

# Close: set a credential
read -r -p "User: " U; read -r -s -p "Password: " P; echo
aws cloudfront-keyvaluestore put-key --region us-east-1 --kvs-arn "$KVS_ARN" --if-match "$(etag)" \
  --key basic-auth --value "Basic $(printf '%s' "$U:$P" | base64)"
unset U P

# Open: delete the key
aws cloudfront-keyvaluestore delete-key --region us-east-1 --kvs-arn "$KVS_ARN" --if-match "$(etag)" \
  --key basic-auth
```

- Even when open, `POST /svc/usage/events` and `/svc/usage/error-reports`, and `GET` of `/link`,
  `/request`, `/pay/<tag>`, `/og.png` and `/favicon.png`, are always public.
- If the function cannot read the store, it returns 503 (fails closed).
- `web_wallet_basic_auth_required` in `iac/zkmoney-app/environment.tf` is `false` on every tier, so
  a missing key means open. Set it to `true` for a tier to make a missing key return 503 instead.

## Change a secret

Values live only in SSM. Terraform never sees them.

```sh
iac/scripts/seed-secrets.sh $ENV                                   # fill anything missing
iac/scripts/seed-secrets.sh $ENV --rotate account-service/ACCOUNT_REGISTRATION_FEE   # replace one value
TIER=$ENV iac/scripts/validate-secrets.sh                          # the same check the deploy runs
```

Then [re-roll](#re-roll-a-service) the service that reads it. Details, and how to add a new secret:
[Secrets](../secrets/README.md).

## Run migrations by hand

Each roll runs pending migrations as a one-off Fargate task before it updates the service, so a
normal deploy needs nothing. Run them by hand only to repair a database whose schema drifted, or
before a service's first roll.

1. [Open a database tunnel](#open-a-database-tunnel) and export `DATABASE_URL` for the service.
2. Run the package's migrate script from a checkout at the deployed commit:

   ```sh
   pnpm --filter @obsidion/zkmoney-api db:migrate
   ENS_DOMAIN=<profile wire domain> pnpm --filter @obsidion/account-service db:migrate
   ```

account-service needs `ENS_DOMAIN` because its migration seeds the reserved-name blocklist under the
tier's domain (`oxidestaging.eth` on staging). Migrations are idempotent.

## Apply Terraform by hand

CI applies `iac/zkmoney-app` when `CD — App Tier IAC` is dispatched with `staging_app` selected, or when `Deploy zkMoney` runs with `infra` selected. Apply by hand only for bring-up or break-glass fixes, and tell the team first: a local apply races CI on the same state lock.

```sh
iac/scripts/tf.sh $ENV zkmoney-app init
iac/scripts/tf.sh $ENV zkmoney-app apply        # shows the plan and asks before changing anything
```

`tf.sh` always adds `-var environment=...`, which Terraform refuses when applying a saved plan file.
Use the interactive `apply` above; type `yes` only after reading the plan.

## Respond to an incident

| Situation                                              | First action                                                                                                                        |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| Suspected leak of the account-service domain-owner key | Set `FREEZE`: [account-service runbook](services.md#stop-all-signing-with-freeze)                                                   |
| Wallet is broken for everyone                          | [Show the maintenance page](#show-the-maintenance-page), then [roll back the wallet](#roll-back-the-wallet)                         |
| A deploy published a bad profile                       | [Roll back the config profile](#roll-back-the-config-profile)                                                                       |
| A service crash-loops after a deploy                   | Read its boot log; it names the missing secret or profile mismatch. [Roll back the service](#roll-back-a-service) if needed         |
| A prod-backed PR preview misbehaves                    | Delete its prefix: [Web wallet hosting](web-wallet-hosting.md#take-down-a-prod-backed-preview)                                      |
| Abuse traffic                                          | Check WAF logs; tighten `backend_waf_rate_limit_per_5min` or `web_wallet_waf_rate_limit_per_5min` in `iac/zkmoney-app/variables.tf` |

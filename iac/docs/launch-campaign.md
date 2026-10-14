---
title: Launch campaign runbook
---

# Launch campaign runbook

How to deploy, operate and bring up the launch campaign. What the infrastructure is: [`iac/launch-campaign/README.md`](../launch-campaign/README.md).

Run `pnpm` commands from `packages/launch-campaign-web`. They pick `AWS_PROFILE=zkmoney-<env>` and the right region from the environment argument; an exported `AWS_PROFILE` still wins. Run `tf.sh` from the repository root.

## Day to day

On a merge to `next` that touches the campaign, CI deploys staging in order: infra, then backend code and migrations, then the front end (`deploy-launch-campaign.yml`). Dev and staging can also be dispatched with **Deploy Launch Campaign (AWS)**; prod deploys from the release tag.

| Task | Command |
| --- | --- |
| Deploy backend code and run migrations | `pnpm deploy:backend <env>` (builds the zips, updates API, authorizer, push worker and facts Lambdas) |
| Run migrations only | `pnpm db:migrate:aws <env>` |
| Build and publish the front end | `pnpm build:frontend <env> && pnpm publish:frontend <env>` (add `--dry-run` to preview) |
| Update secrets | Edit `.env.secrets.<env>`, then `pnpm secrets:push <env>` |
| Change infrastructure | Build the three zips, then `iac/scripts/tf.sh <env> launch-campaign apply` |
| Open a database tunnel | `pnpm db:tunnel <env>`, then connect to `127.0.0.1:15432` |
| Tail API logs | `aws logs tail /aws/lambda/launch-campaign-api-<env> --region <region> --since 15m --follow` |
| Run the facts forwarder now | `pnpm facts:forward:aws <env>` (`-- --dry` to preview) |

`pnpm build:frontend` reads the `VITE_*` variables from the `launch-campaign-<env>` GitHub environment through `gh`. `publish:frontend` uploads hashed assets first and `index.html` last, invalidates, and refuses a bundle whose `VITE_SITE_ORIGIN` differs from Terraform's `site_url`.

## How CI deploys

```mermaid
flowchart LR
  push["Merge to next"] --> cd["deploy-launch-campaign.yml"]
  disp["Dispatch or release tag"] --> main["deploy-new-campaign.yml"]
  cd --> main
  main --> infra["campaign-infra.yml<br/>build zips, terraform apply"]
  infra --> be["campaign-backend.yml<br/>update Lambda code, migrate"]
  be --> fe["campaign-frontend.yml<br/>build, check, publish"]
```

Every layer runs in the `launch-campaign-<env>` GitHub environment under the tier's admin role (`AWS_DEPLOY_ROLE_ARN` variable). Dispatch inputs: `target`, `infra`, `backend`, `frontend`, `dry_run`.

## Edge keys

Both keys live in the front-end KeyValueStore in `us-east-1`. Set up the helper once per shell:

```sh
ENV=staging
export AWS_PROFILE=zkmoney-$ENV
KVS_ARN=$(iac/scripts/tf.sh $ENV launch-campaign output -raw frontend_auth_kvs_arn)
etag() { aws cloudfront-keyvaluestore describe-key-value-store --region us-east-1 \
  --kvs-arn "$KVS_ARN" --query ETag --output text; }
```

### Close or open the site

```sh
# Close: require a login
read -r -p "User: " U; read -r -s -p "Password: " P; echo
aws cloudfront-keyvaluestore put-key --region us-east-1 --kvs-arn "$KVS_ARN" --if-match "$(etag)" \
  --key basic-auth --value "Basic $(printf '%s' "$U:$P" | base64)"
unset U P

# Open: remove the login
aws cloudfront-keyvaluestore delete-key --region us-east-1 --kvs-arn "$KVS_ARN" --if-match "$(etag)" --key basic-auth
```

A successful login sets a one-year `__Host-basic-auth` cookie. Writing a new value revokes every cookie.

### Set or rotate the origin stamp

`origin-secret` must match `CAMPAIGN_ORIGIN_SECRET` in the API secret. The authorizer caches results for 300 seconds, so rotate in this order:

1. Put the new value in `CAMPAIGN_ORIGIN_SECRET` and the old one in `CAMPAIGN_ORIGIN_SECRET_PREVIOUS` in `.env.secrets.<env>`, then `pnpm secrets:push <env>`.
2. Clear the authorizer cache:

   ```sh
   aws apigatewayv2 reset-authorizers-cache --region <region> --stage-name '$default' \
     --api-id "$(iac/scripts/tf.sh $ENV launch-campaign output -raw api_gateway_id)"
   ```

3. Write the new value to the edge:

   ```sh
   read -r -s -p "CAMPAIGN_ORIGIN_SECRET: " S; echo
   aws cloudfront-keyvaluestore put-key --region us-east-1 --kvs-arn "$KVS_ARN" --if-match "$(etag)" \
     --key origin-secret --value "$S"
   unset S
   ```

4. Remove `CAMPAIGN_ORIGIN_SECRET_PREVIOUS`, push secrets again, and clear the cache again.

## Close the campaign

`campaign_closed` ([`variables.tf`](../launch-campaign/variables.tf)) closes one tier. It creates the `launch-campaign-frontend-<env>-closed-redirect` function and puts it on the site's page behaviors and on the invite host. Every page then answers `302` to `https://wallet.<zone>/`, and an invite link carries its code or `@<tag>` as `?invite=`. `/api/*` keeps the site function, because the wallet still calls the campaign API. The bucket, API, Lambdas, RDS and WAF do not change.

The apply workflows pass only `-var environment`, so the switch is the variable's default. To close a tier:

1. Make sure that the tier's wallet is live: `curl -sI https://wallet.<zone>/` answers `200`.
2. Set the tier to `true` in the `campaign_closed` default, in a PR.
3. Run `scripts/deployctl infra plan --target <env> --root launch-campaign --pr <number>`, with the PR from step 2: the campaign root only plans through a PR's plan comment. Expect one function to create and the site and invite distributions to update in place. Stop if the plan destroys anything.
4. Merge and deploy. Each tier applies through `campaign-infra.yml`: staging on the push to `next`, dev through the branch deploy, prod from a release tag.
5. After the distributions deploy, check both hosts:

```shell
curl -sI https://launch.<zone>/ | grep -i '^location'          # https://wallet.<zone>/
curl -sI https://invite.<zone>/k7mv2xq | grep -i '^location'   # https://wallet.<zone>/?invite=k7mv2xq
curl -sI https://invite.<zone>/@alice | grep -i '^location'    # https://wallet.<zone>/?invite=@alice
```

Rollback: set the tier back to `false` and apply. The distributions return to the campaign functions before Terraform deletes the redirect function. Browsers do not cache a `302`.

## Bring up an environment

One time per environment. The [dev campaign cutover](../../docs/deploy-dev-campaign.md) covers dev's move off Neon and Vercel.

| | dev | staging | prod |
| --- | --- | --- | --- |
| Profile | `zkmoney-dev` | `zkmoney-staging` | `zkmoney-prod` |
| Region | `eu-west-2` | `us-east-1` | `us-east-1` |
| GitHub environment | `launch-campaign-dev` | `launch-campaign-staging` | `launch-campaign-production` |

1. **Account root.** Apply `iac/accounts/<env>` so the zone exists, and set `AWS_DEPLOY_ROLE_ARN` in the GitHub environment to its admin role. On dev, apply this campaign root first: it creates the account's GitHub OIDC provider, which `iac/accounts/dev` needs.

2. **First apply, direct database.** A fresh environment has an empty proxy secret, so start direct. Takes 10 to 15 minutes.

   ```sh
   (cd packages/launch-campaign-web && pnpm build:api-lambda && pnpm build:push-lambda && pnpm build:facts-lambda)
   iac/scripts/tf.sh <env> launch-campaign init
   iac/scripts/tf.sh <env> launch-campaign apply -var rds_proxy_enabled=false -var database_connection_mode=direct
   ```

3. **Database app role.** Start `pnpm db:tunnel <env>` and leave it running (`TargetNotConnected` means the bastion is still registering; wait a minute). In a second terminal:

   ```sh
   cd packages/launch-campaign-web && pnpm exec tsx scripts/setup-database.ts <env>
   ```

   It creates the `campaign_app` login, fills the proxy secret and writes the API and worker `DATABASE_URL`s.

4. **Secrets.** Copy `.env.example` to `.env.secrets.<env>`, fill every key (see [The API secret](../launch-campaign/README.md#the-api-secret)), add the site URL to `TRUSTED_ORIGINS`, then `pnpm secrets:push <env>`.

5. **Edge keys.** Write `origin-secret` with the same value as `CAMPAIGN_ORIGIN_SECRET` ([above](#set-or-rotate-the-origin-stamp)). Add `basic-auth` if the site should be closed.

6. **Migrations.** `pnpm db:migrate:aws <env>` answers `{"applied":[...]}`. A second run answers `{"applied":[]}`.

7. **Switch to RDS Proxy** (staging, prod): follow [Database and RDS Proxy](../launch-campaign/README.md#database-and-rds-proxy) steps 3 and 4.

8. **Front end.** Set the `VITE_*` variables in the GitHub environment (`VITE_SITE_ORIGIN` must equal `BETTER_AUTH_URL`; `VITE_WALLET_URL` is the tier's wallet), then:

   ```sh
   pnpm build:frontend <env> && pnpm publish:frontend <env>
   ```

9. **Smoke test.**

   ```sh
   SITE=$(iac/scripts/tf.sh <env> launch-campaign output -raw site_url)
   INVITE=$(iac/scripts/tf.sh <env> launch-campaign output -raw invite_url)
   curl -sS -o /dev/null -w '%{http_code}\n' "$SITE/api/auth/get-session"           # 200, not 503
   curl -sS -o /dev/null -w '%{http_code} %{redirect_url}\n' "$INVITE/"           # 302 to the site
   DEPLOYED_URL="$SITE" pnpm --filter @obsidion/launch-campaign-web test
   ```

   Add `-u user:pass` (and `DEPLOYED_BASIC_AUTH=user:pass`) while the gate is on. In a browser: sign in with X, create a passkey, open an invite through `$INVITE/<code>`, and receive a web push.

## Facts forwarder

Staging and prod run `launch-campaign-facts-<env>` every hour. It reads PostHog keys from the tier's `zkmoney-api` SSM tree and the facts key from `/obsidion/<env>/launch-campaign-facts/FACTS_UUID_KEY` (`eu-west-2`). Failures land in the queue from the `facts_failure_queue_url` output. Check the setup with `pnpm facts:forward:aws <env> -- --dry`: it should report `keyBinding` `"matched"` or `"would bind"`. Details: [Campaign dashboards](../../docs/analytics/campaign-dashboards.md#operating-the-forwarder).

## Incidents

| Situation | Action |
| --- | --- |
| Close the campaign to the public | [Write `basic-auth`](#close-or-open-the-site) |
| The origin stamp leaked | [Rotate it](#set-or-rotate-the-origin-stamp) |
| A prod-backed campaign preview stamp leaked | Delete `origin-secret` from the prod-preview KeyValueStore, then rotate `CAMPAIGN_PREVIEW_ORIGIN_SECRET`: [Web wallet hosting](web-wallet-hosting.md#take-down-a-prod-backed-preview) |
| A bad backend deploy | Re-run `pnpm deploy:backend <env>` from the last good commit |
| A bad front-end publish | Restore the previous `index.html` version in the versioned front-end bucket and invalidate `/index.html`, or republish the last good commit |

# accounts/prod

Account-level setup for the prod AWS account: the `zk.money` zone and its DNSSEC, delegations to other accounts, the prod CI role, alert delivery to Slack and Grafana OnCall, log forwarding to Sentinel, and mail DNS.

## At a glance

| | |
| --- | --- |
| Account | `478111025638` |
| Region | `eu-west-2`, plus `us-east-1` for the DNSSEC key, Route 53 Domains and the edge alert topic |
| Hosted zone | `zk.money` |
| DNSSEC | KSK `zk-money-ksk`, KMS key `alias/dnssec/zk-money` (`us-east-1`); DS published at the `.money` registry by `aws_route53domains_delegation_signer_record` |
| Delegations | `staging` (staging account, with its DS record), `preview` (staging account), `oxide` (Oxide's account), `plyg` (dev account). The `dev` delegation is not in Terraform |
| State | `obsidion-tfstate` / `iac/envs/prod/core/terraform.tfstate` (note: not the app tier's `obsidion-tfstate-prod`) |
| Applied by | A workstation only. CI runs `fmt` only: `validate` needs the private Sentinel module (see [Sentinel log forwarding](#sentinel-log-forwarding)) |

| Role | Can do | Trusted for | Wired as |
| --- | --- | --- | --- |
| `github-actions-admin-prod` | AdministratorAccess | `environment:production`, `environment:launch-campaign-production`, `environment:maintenance-production` | Secret `AWS_DEPLOY_ROLE_PROD` (in `production` and `maintenance-production`); variable `AWS_DEPLOY_ROLE_ARN` in `launch-campaign-production` |
| `obsidion-prod-slack-alerts` | CloudWatch read, for Amazon Q in Slack | `chatbot.amazonaws.com` | Slack channel configuration |

## Records in `dns.tf`

| Name | Type | Points to |
| --- | --- | --- |
| apex, `www`, `old` | A alias | Existing CloudFront distributions (apex also AAAA) |
| `paylink`, `paylink.test`, `auth`, `docs` | CNAME | Vercel projects |
| apex, `_dmarc` | TXT | SPF and DMARC for `zk.money` |
| `_ens` | TXT | ENS DNS-import anchor |
| `_`, `_www` | TXT | The apex distribution's domain, for the alias move (below) |
| `mailgun`, `krs._domainkey.mailgun`, `_dmarc.mailgun`, `email.mailgun` | TXT, MX, CNAME | Mailgun sending domain (below) |
| `staging`, `preview`, `oxide`, `plyg` | NS | Delegated subzones |
| `staging` | DS | Staging's DNSSEC key |

Service records (`wallet.`, `account.`, `api.`, `cdn.`, `addresses.`, `*.`, `launch.`, `invite.`) belong to the app and campaign roots, not here. `download.zk.money` was created by hand and is not managed by Terraform.

## Apply

The Slack identifiers and the OnCall URL are required so an apply can never silently remove an alert destination. The Slack values are ids, not secrets. The OnCall URL is a secret: read it from the prompt, not the command line.

```sh
terraform -chdir=iac/accounts/prod init
read -rs 'TF_VAR_oncall_sns_endpoint?OnCall SNS URL: ' && export TF_VAR_oncall_sns_endpoint
terraform -chdir=iac/accounts/prod plan -input=false \
  -var 'slack_alerts_workspace_id=<T...>' \
  -var 'slack_alerts_channel_id=<C... or G...>' \
  -out=/tmp/prod-account.tfplan
terraform -chdir=iac/accounts/prod show /tmp/prod-account.tfplan     # read it; watch zone and DNSSEC changes
terraform -chdir=iac/accounts/prod apply /tmp/prod-account.tfplan
```

Apply this root before either prod app root: their alarms publish to the topics it creates.

After apply, set `deploy_oidc_role_arn` as secret `AWS_DEPLOY_ROLE_PROD` (env `production`) and variable `AWS_DEPLOY_ROLE_ARN` (env `launch-campaign-production`).

## Delegate a subzone

1. Apply the child zone's root and read its name servers (staging: `terraform output preview_zone_name_servers`, or the staging zone's NS set).
2. Update the matching NS record in `dns.tf`. For a signed child, also update its DS record.
3. Plan, check that only those records change, and apply.
4. Check: `dig NS <child>.zk.money +short`.

## Apex short links

`zk.money` and `www.zk.money` are served by the apex distribution in `apex-links.tf`. Its viewer-request function answers every request: `/p`, `/r`, `/connect` and `/pay/<tag>` redirect to the matching `wallet.zk.money` page with only `utm_*` parameters kept, and everything else redirects to `https://wallet.zk.money/`. The origin is a placeholder no request reaches. `node --test iac/accounts/prod/function/apex-links.test.mjs` exercises the function.

The certificate covers both names. The apex's validation record is the one the prod tier's `*.zk.money` certificate already publishes (`iac/modules/app-tier/dns.tf`), so only `www`'s is created here.

### Moving the names onto it

Both names are held by distributions in the Labs management account (`278380418400`): `E3KTTO4MPL95Y` (`zk.money`, also `aztec-connect-prod.zk.money`) and `E28INPZ5UKJP88` (`www.zk.money`). CloudFront refuses a name another distribution holds, so `apex_aliases_moved` keeps the aliases off until they are moved. A move from another account needs the source distribution disabled, so `zk.money` and `www.zk.money` fail from step 3 until step 4's deploy finishes (about 5 to 15 minutes). Tell the management account's owners first, and pick a quiet time.

1. Apply with the `_` and `_www` TXT records, which hold the apex distribution's domain (`terraform output apex_distribution_domain_name`). Check: `dig TXT _.zk.money +short`.
2. Prepare the follow-up change and review its plan: set `apex_aliases_moved`'s default to `true` in `variables.tf`, so no later apply strips the names; point the `""` A/AAAA and `www` A/AAAA records in `dns.tf` at the apex distribution; delete the `_` and `_www` TXT records.
3. Disable both source distributions with the management account's admin role, and wait for each to deploy:

   ```sh
   for id in E3KTTO4MPL95Y E28INPZ5UKJP88; do
     aws cloudfront get-distribution-config --id "$id" > "/tmp/$id.json"
     jq '.DistributionConfig.Enabled = false | .DistributionConfig' "/tmp/$id.json" > "/tmp/$id.off.json"
     aws cloudfront update-distribution --id "$id" --if-match "$(jq -r .ETag "/tmp/$id.json")" \
       --distribution-config "file:///tmp/$id.off.json"
   done
   aws cloudfront wait distribution-deployed --id E3KTTO4MPL95Y
   aws cloudfront wait distribution-deployed --id E28INPZ5UKJP88
   ```

   Until step 4, re-enabling them is the rollback.
4. Move each name with the prod account's role: `aws cloudfront associate-alias --target-distribution-id <apex_distribution_id> --alias zk.money`, then `--alias www.zk.money`. Then `aws cloudfront wait distribution-deployed --id <apex_distribution_id>`. CloudFront serves by hostname, so the names answer from the apex distribution even before DNS changes.
5. Apply step 2's change. Its plan shows no alias change on the distribution.
6. Check: `curl -sI https://zk.money/p` answers `302` with `location: https://wallet.zk.money/link`; `https://zk.money/` and `https://www.zk.money/r` redirect to the wallet.
7. Set `VITE_ZK_MONEY_LINK_HOST=true` for the production wallet build so new links mint on the apex.

Staging's apex sits on the wallet distribution and serves short links from its own viewer-request function (`web_wallet_apex_links` in `iac/zkmoney-app/environment.tf`).

## Alerts

Prod alarms go to Slack through Amazon Q Developer in chat applications, and page on-call through Grafana OnCall.

| Resource | Name |
| --- | --- |
| SNS topic, `eu-west-2` | `obsidion-prod-alerts-eu-west-2` (app tier regional alarms) |
| SNS topic, `us-east-1` | `obsidion-prod-alerts-us-east-1` (CloudFront and campaign alarms) |
| Chat configuration | `obsidion-prod-alerts`, one Slack channel |
| SNS subscriptions | HTTPS, one per topic, to the Grafana OnCall Amazon SNS integration (`oncall.tf`) |

Both topics are KMS-encrypted (`iac/modules/lib/alert-topic`). No Slack webhook or token is stored in Terraform. Channel members must authorize individually before Amazon Q can run AWS actions for them.

The OnCall URL is on the Amazon SNS integration's page in Grafana OnCall. Anyone holding it can page on-call. It lives in the encrypted Terraform state, never in code. OnCall confirms each subscription itself; the apply fails if it does not.

First-time setup: a Slack workspace admin authorizes Amazon Q against the prod account and invites `@Amazon Q` to the channel. Record the workspace id (`T...`) and channel id (`C...` public, `G...` private).

## Sentinel log forwarding

`sentinel.tf` ships prod CloudWatch logs to Sentinel (log source `zkmoney`) through the `sentinel_log_stream` module from the private `aztec-labs-eng/chainalert-sentinel` repo, so `init` needs GitHub read access to it.

| Resource | Name |
| --- | --- |
| Firehose stream, `eu-west-2` | `obsidion-prod-sentinel-logs`, pinned as the source's ARN in Sentinel |
| Subscription filters | `/ecs/obsidion-prod-account-service`, `/ecs/obsidion-prod-zkmoney-api`, `/oxide/tee/oxide-tee-sky-prod-flt-sky-v1/router` |
| Failed-batch bucket | `obsidion-prod-sentinel-logs-backup-478111025638` |
| Access key | Secrets Manager `sentinel/log-stream/zkmoney/access-key`, `{"api_key": "<key>"}` |
| Ingest URL | SSM `/sentinel/log-stream/zkmoney/ingest-url` |

Firehose reads the access key from the secret at delivery time, so the key is not in Terraform state. To rotate it, rotate the key in Sentinel, then `put-secret-value` with the new one. Firehose picks it up within 10 minutes and Sentinel accepts the previous key until the next rotation, so nothing is applied.

A log group only reaches Sentinel from the moment its subscription filter exists, and only from `eu-west-2`.

## Mailgun

`mailgun.zk.money` sends the wallet's feedback email (`feedback@mailgun.zk.money`).

| Record | Purpose |
| --- | --- |
| TXT `mailgun` | SPF |
| TXT `krs._domainkey.mailgun` | DKIM public key |
| MX `mailgun` | `10 mxa.mailgun.org.`, `10 mxb.mailgun.org.` |
| CNAME `email.mailgun` | Click tracking (`mailgun.org.`) |
| TXT `_dmarc.mailgun` | `p=reject; adkim=s; aspf=s; pct=100`, reports to Mailgun and OnDMARC |

DMARC uses strict alignment: mail passes only when SPF or DKIM authenticates exactly `mailgun.zk.money`. This record overrides the parent's `sp=reject` for the subdomain, so it must keep `p=reject` itself.

After a change, click **Verify DNS settings** in Mailgun, send a feedback email, and check the recipient's `Authentication-Results` header shows `dmarc=pass`. The service side needs `MAILGUN_DOMAIN`, `MAILGUN_API_KEY` and `FEEDBACK_EMAIL_TO` in zkmoney-api's SSM ([service runbook](../../docs/services.md#zkmoney-api)).

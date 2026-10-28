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

Short links (`zk.money/p#…`, `zk.money/r#…`) land on the apex, which is the site's CloudFront distribution (`dbxgvn2ahohf9.cloudfront.net`, the `""` alias in `dns.tf`). `apex-links.tf` publishes the viewer-request function that redirects `/p`, `/r`, `/connect` and `/pay/<tag>` to `wallet.zk.money` and passes everything else to the site; `node --test iac/accounts/prod/function/apex-links.test.mjs` exercises it. The site's distribution was made by hand, so it joins this root by import, with Terraform writing its configuration from the live one rather than anyone guessing it.

1. Find the distribution's id: `aws cloudfront list-distributions --query "DistributionList.Items[?DomainName=='dbxgvn2ahohf9.cloudfront.net'].Id" --output text`.
2. Add `apex-distribution-import.tf`, then generate the configuration: `terraform -chdir=iac/accounts/prod plan -input=false -generate-config-out=apex-distribution.tf <the -var flags from Apply>`.

   ```hcl
   import {
     to = aws_cloudfront_distribution.apex
     id = "<id>"
   }
   ```
3. Read `apex-distribution.tf`. Drop read-only attributes the plan rejects, then plan again until it shows the import and no change to the distribution.
4. In `default_cache_behavior`, add the function. CloudFront takes one viewer-request function per behavior: if one is already associated, fold its logic into `function/apex-links.js` first.

   ```hcl
   function_association {
     event_type   = "viewer-request"
     function_arn = aws_cloudfront_function.apex_links.arn
   }
   ```

5. Plan (the import, the function and one association change), apply, then check: `curl -sI https://zk.money/p` answers `302` with `location: https://wallet.zk.money/link`, and `curl -sI https://zk.money/` is the site as before.
6. Commit `apex-distribution.tf`, delete the import file, and set `VITE_ZK_MONEY_LINK_HOST=true` for the production wallet build so new links mint on the apex.

Staging's apex already sits on the wallet distribution and serves short links from its own viewer-request function (`web_wallet_apex_links` in `iac/zkmoney-app/environment.tf`).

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
| Subscription filters | `/ecs/obsidion-prod-account-service`, `/ecs/obsidion-prod-zkmoney-api`, `/ecs/obsidion-prod-oidc-jwk-cron`, `/oxide/tee/oxide-tee-sky-prod-flt-sky-v1/router` |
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

# accounts/prod

Account-level setup for the prod AWS account: the `zk.money` zone and its DNSSEC, delegations to other accounts, the prod CI role, the Slack alert channel, and mail DNS.

## At a glance

| | |
| --- | --- |
| Account | `478111025638` |
| Region | `eu-west-2`, plus `us-east-1` for the DNSSEC key, Route 53 Domains and the edge alert topic |
| Hosted zone | `zk.money` |
| DNSSEC | KSK `zk-money-ksk`, KMS key `alias/dnssec/zk-money` (`us-east-1`); DS published at the `.money` registry by `aws_route53domains_delegation_signer_record` |
| Delegations | `staging` (staging account, with its DS record), `preview` (staging account), `oxide` (Oxide's account). The `dev` delegation is not in Terraform |
| State | `obsidion-tfstate` / `iac/envs/prod/core/terraform.tfstate` (note: not the app tier's `obsidion-tfstate-prod`) |
| Applied by | A workstation only. CI runs `fmt` and `validate` |

| Role | Can do | Trusted for | Wired as |
| --- | --- | --- | --- |
| `github-actions-admin-prod` | AdministratorAccess | `environment:production`, `environment:launch-campaign-production` | Secret `AWS_DEPLOY_ROLE_PROD`; variable `AWS_DEPLOY_ROLE_ARN` in `launch-campaign-production` |
| `obsidion-prod-slack-alerts` | CloudWatch read, for Amazon Q in Slack | `chatbot.amazonaws.com` | Slack channel configuration |

## Records in `dns.tf`

| Name | Type | Points to |
| --- | --- | --- |
| apex, `www`, `old` | A alias | Existing CloudFront distributions (apex also AAAA) |
| `paylink`, `paylink.test`, `auth`, `docs` | CNAME | Vercel projects |
| apex, `_dmarc` | TXT | SPF and DMARC for `zk.money` |
| `_ens` | TXT | ENS DNS-import anchor |
| `mailgun`, `krs._domainkey.mailgun`, `_dmarc.mailgun`, `email.mailgun` | TXT, MX, CNAME | Mailgun sending domain (below) |
| `staging`, `preview`, `oxide` | NS | Delegated subzones |
| `staging` | DS | Staging's DNSSEC key |

Service records (`wallet.`, `account.`, `api.`, `cdn.`, `addresses.`, `*.`, `launch.`, `invite.`) belong to the app and campaign roots, not here. `download.zk.money` was created by hand and is not managed by Terraform.

## Apply

The Slack identifiers are required so an apply can never silently remove the alert integration. They are ids, not secrets.

```sh
terraform -chdir=iac/accounts/prod init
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

## Slack alerts

Prod alarms go to Slack through Amazon Q Developer in chat applications.

| Resource | Name |
| --- | --- |
| SNS topic, `eu-west-2` | `obsidion-prod-alerts-eu-west-2` (app tier regional alarms) |
| SNS topic, `us-east-1` | `obsidion-prod-alerts-us-east-1` (CloudFront and campaign alarms) |
| Chat configuration | `obsidion-prod-alerts`, one Slack channel |

Both topics are KMS-encrypted (`iac/modules/lib/alert-topic`). No Slack webhook or token is stored in Terraform. Channel members must authorize individually before Amazon Q can run AWS actions for them.

First-time setup: a Slack workspace admin authorizes Amazon Q against the prod account and invites `@Amazon Q` to the channel. Record the workspace id (`T...`) and channel id (`C...` public, `G...` private).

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

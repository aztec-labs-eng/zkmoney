# accounts/prod

Account-level setup for the prod AWS account: the `zk.money` zone and its DNSSEC, delegations to other accounts, the prod CI roles, alert delivery to Slack and Grafana OnCall, log forwarding to Sentinel, and mail DNS.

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
| `github-actions-admin-prod` | AdministratorAccess limited by the deployment boundary | `environment:production` | Secret `AWS_DEPLOY_ROLE_PROD` in env `production` |
| `github-actions-static-sites-prod` | Publish the prod websites (apex, download and docs, auth), read their hosting facts, invalidate prod distributions | `environment:sites-production` | Variable `AWS_ROLE_ARN` in env `sites-production` |
| `github-actions-maintenance-prod` | Swap wallet pages, read two hosting facts, invalidate prod distributions | `environment:maintenance-production` | `AWS_MAINTENANCE_ROLE_ARN` variable in `maintenance-production` |
| `github-actions-feature-config-prod` | Publish `features/v6/current.json`, read two config-store facts, invalidate prod distributions | `environment:cdn-production` | `AWS_ROLE_ARN` secret in `cdn-production` |
| `github-actions-oxide-periphery-prod` | AdministratorAccess limited by the periphery boundary, 2 h sessions | `environment:oxide-periphery-prod` and `environment:periphery-production` | `AWS_DEPLOYMENT_ROLE_ARN` in both environments ([Oxide periphery](../../oxide-periphery/README.md#set-up-the-github-environment)) |
| `obsidion-prod-slack-alerts` | CloudWatch read, for Amazon Q in Slack | `chatbot.amazonaws.com` | Slack channel configuration |

## Deployment boundary

The production release uses one role for every layer. Its boundary in app_deploy_boundary.tf permits existing ECS rollouts and migrations, image and wallet publication, contract deployment, and app DNS changes. PassRole is limited to the existing ECS task/execution roles, wallet proxy Lambda role, and bastion EC2 role, each for its own service.

IAM mutations and KMS key administration require operator preparation before a release that needs them. App A/AAAA records and ACM-shaped validation CNAMEs remain writable in the existing zone; registrar, DNSSEC, delegation, account, and Identity Center administration are excluded. DNS destinations are not constrained.

S3 access covers the app's hosting buckets, the exact app Terraform state and lock keys, and the two mainnet contract-resume objects. Hosting buckets permit normal Terraform configuration and content changes, including deletion and updates to older generations. State buckets retain deletion, version-history, lifecycle, encryption, policy, ACL, and replication protections. The Terraform lock remains deletable; the current state and contract-resume objects do not.

The release session can read current SSM parameters and write infrastructure facts. Direct service/deploy-secret writes, alternate role sessions, interactive commands, direct KMS signing, and destructive key operations are blocked. Existing workload code retains its runtime permissions, including account-service signing and the bastion's database/parameter access.

This boundary intentionally leaves broad control over app hosting and other deployment services, including SNS, Firehose, CloudTrail, and log management. It does not protect hosting history or policies from the release role. Review a production plan for identity, key, or state-bucket changes that need an operator before applying.

## Periphery deployment boundary

The Oxide periphery role has its own boundary, in oxide_periphery_deploy_boundary.tf, because its pipeline creates what the app boundary forbids: IAM roles, KMS keys and grants, Secrets Manager secrets it reads back, and an SSM command on the resolver's bootstrap host. The boundary stays at the service level. Only three services are scoped:

- IAM writes, PassRole included, cover the roles, instance profiles and policies named `zkmoney-*` and the OTel collector's `oxide-otel-collector-*` roles, plus service-linked roles. Every role it creates, adds permissions to or changes the trust policy of must carry this same boundary, and it can't remove one, so a role it makes or takes over can do no more than it can.
- Secrets Manager covers secrets named `zkmoney*`. Of the RDS-managed `rds!*` secrets it can create, tag and describe any, but read only those of its own `zkmoney-*` databases, so it can't read the app database's master password.
- Route 53 changes stay in the `zk.money` zone and to A, AAAA and CNAME records, so delegations, DNSSEC and mail records are out of reach.

Account, organization, Identity Center and registrar administration are excluded, as in the app boundary. Everything else, S3, SSM and KMS included, is open at the service level. zk.money's own keys are protected by their key policies instead.

The production account-service domainOwner key and the DNSSEC KSK key each deny this deploy role and its `zkmoney-*` and `oxide-otel-collector-*` role namespaces in their own key policy. Those principals can't sign with either key, disable it, schedule its deletion, change its key policy or create grants on it. The namespaces are the ones this boundary lets the role create and change, so a role it creates later is covered too. Each key's own root owns its deny: the prod app root (`iac/zkmoney-app`, through `modules/lib/kms-signing-key`) for the domainOwner key, and this root (`dns.tf`) for the DNSSEC key. No key ARN passes between roots, and a replacement domainOwner key carries the deny from its first apply. If this boundary's role namespaces change, change `denied_signing_principal_arns` in `modules/app-tier/account-service.tf` to match. The account-service task, operators, the account root and Route 53's DNSSEC service keep their access, as do permissions on Oxide's own keys such as Etherplan's. Both denies govern KMS calls by these principals, not code executing as the account-service task.

## Records in `dns.tf`

| Name | Type | Points to |
| --- | --- | --- |
| `old` | A alias | A CloudFront distribution in the Labs management account |
| apex | TXT | SPF and Google site verification for `zk.money` |
| `_dmarc` | TXT | DMARC for `zk.money` |
| `_ens` | TXT | ENS DNS-import anchor |
| `mailgun`, `krs._domainkey.mailgun`, `_dmarc.mailgun`, `email.mailgun` | TXT, MX, CNAME | Mailgun sending domain (below) |
| `staging`, `preview`, `oxide`, `plyg` | NS | Delegated subzones |
| `staging` | DS | Staging's DNSSEC key |

Service records (`wallet.`, `account.`, `api.`, `cdn.`, `addresses.`, `*.`, `launch.`, `invite.`) belong to the app and campaign roots, not here. `download.` and `docs.` belong to [`iac/websites`](../../websites/README.md).

## Apply

Follow the [maintenance role cutover](../../docs/operations.md#maintenance-role-cutover) before merging the workflow change. Preserve existing environment protections; this migration adds none.

Before applying the feature-config publisher role, restrict the `cdn-production` GitHub environment to `main` and require reviewers.

The Slack identifiers and the OnCall URL are required so an apply can never silently remove an alert destination. The Slack values are ids, not secrets. The OnCall URL is a secret: read it from the prompt, not the command line.

```sh
terraform -chdir=iac/accounts/prod init -lockfile=readonly
read -rs 'TF_VAR_oncall_sns_endpoint?OnCall SNS URL: ' && export TF_VAR_oncall_sns_endpoint
terraform -chdir=iac/accounts/prod plan -input=false \
  -var 'slack_alerts_workspace_id=<T...>' \
  -var 'slack_alerts_channel_id=<C... or G...>' \
  -out=/tmp/prod-account.tfplan
terraform -chdir=iac/accounts/prod show /tmp/prod-account.tfplan     # read it; watch zone and DNSSEC changes
terraform -chdir=iac/accounts/prod apply /tmp/prod-account.tfplan
```

Apply this root before either prod app root: their alarms publish to the topics it creates. The domainOwner key's deny applies with the prod app root (`iac/scripts/tf.sh prod zkmoney-app apply`), from a workstation, because the app release role can't change key policies. Then, before the next prod Oxide periphery deploy, [apply `iac/oxide-periphery`](../../oxide-periphery/README.md#apply) for prod from a workstation. That apply puts the periphery boundary on the roles the root already has, which the boundary needs before the deploy role can change them. A deploy can't do it, because each of its stages refuses a plan that changes anything outside its own release.

## After apply

| Output | Put it in |
| --- | --- |
| `deploy_role_arn` | Secret `AWS_DEPLOY_ROLE_PROD` in GitHub environment `production` |
| `static_sites_role_arn` | Variable `AWS_ROLE_ARN` in GitHub environment `sites-production` |
| `maintenance_role_arn` | Set variable `AWS_MAINTENANCE_ROLE_ARN` in GitHub environment `maintenance-production` |
| `feature_config_publish_role_arn` | Secret `AWS_ROLE_ARN` in GitHub environment `cdn-production` |
| `oxide_periphery_deploy_role_arns` | Variable `AWS_DEPLOYMENT_ROLE_ARN` in GitHub environment `oxide-periphery-prod` |

## Delegate a subzone

1. Apply the child zone's root and read its name servers (staging: `terraform output preview_zone_name_servers`, or the staging zone's NS set).
2. Update the matching NS record in `dns.tf`. For a signed child, also update its DS record.
3. Plan, check that only those records change, and apply.
4. Check: `dig NS <child>.zk.money +short`.

## Apex

`zk.money` and `www.zk.money`, their alias records and their certificate belong to [`iac/websites`](../../websites/README.md), as do `auth.zk.money`'s hosting and CNAME. This root keeps the zone.

The names moved to this account from the Labs management account (`278380418400`), where `E3KTTO4MPL95Y` (`zk.money`, `aztec-connect-prod.zk.money`) and `E28INPZ5UKJP88` (`www.zk.money`) remain, disabled, until they are deleted there.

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

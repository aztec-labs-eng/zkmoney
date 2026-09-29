# Production account infrastructure

This Terraform root owns the `zk.money` public hosted zone, DNSSEC, its subzone delegations (`staging`, `oxide`, and `preview` for the staging-hosted prod-backed wallet previews, name servers pinned in `dns.tf` like the others), and the production deployment role. Apply it from a workstation with access to the existing zone and the S3 state configured in `main.tf`. CI validates this root but does not plan or apply it.

## Production alerts in Slack

This root owns the production alert transport independently of the application roots: one encrypted SNS topic in `eu-west-2`, one encrypted SNS topic in `us-east-1`, and one account-wide Amazon Q Developer in chat applications configuration that routes both topics to a single Slack channel. The `us-east-1` topic is shared by CloudFront and launch-campaign alarms because both alarm sets live in that region.

Before the first apply, a Slack workspace administrator must authorize Amazon Q Developer in chat applications against the production AWS account and invite `@Amazon Q` to the destination channel. Record the workspace/team ID (`T...`) and channel ID (`C...` for a public channel or `G...` for a private channel). They are identifiers, not secrets, but are required inputs so a later account-root apply cannot silently remove the integration by omitting optional values.

This is phase 1 of the alert cutover. Apply this root and verify the Slack integration before changing any alarm action. The existing application-owned topics and KMS keys are not referenced, changed, or destroyed by this phase. A later phase will repoint production alarms to these account-owned topics and only then retire the unused application-owned transport.

```sh
terraform -chdir=iac/accounts/prod init
terraform -chdir=iac/accounts/prod plan -input=false \
  -var 'slack_alerts_workspace_id=PLACEHOLDER' \
  -var 'slack_alerts_channel_id=PLACEHOLDER' \
  -out=/tmp/prod-alerts.tfplan
terraform -chdir=iac/accounts/prod show /tmp/prod-alerts.tfplan
terraform -chdir=iac/accounts/prod apply /tmp/prod-alerts.tfplan
```

The channel role carries only AWS's notification-only CloudWatch read surface, and the same customer-managed policy is set explicitly as its guardrail. Channel members must provide individual authorization before Amazon Q can perform interactive AWS actions. No Slack webhook or OAuth token is stored in Terraform.

## Mailgun DNS

[ULT-856](https://linear.app/aztec-labs/issue/ULT-856/finish-mailgun-domain-setup) configures `mailgun.zk.money` with SPF, DKIM, MX, a tracking CNAME, and DMARC. The two priority-10 MX destinations share one record set. The three TXT record sets use TTL 60; MX and CNAME use TTL 300.

All five record sets are defined in `dns.tf`, including the complete Mailgun DKIM public key and DMARC policy. Each TXT value fits within the 255-byte limit for a single string.

The DMARC policy at `_dmarc.mailgun.zk.money` is enforced: `p=reject; adkim=s; aspf=s; pct=100`. Strict alignment means a message passes only when SPF or DKIM authenticates exactly `mailgun.zk.money`; a pass for a parent or sibling domain is not enough. Receivers are asked to reject all other mail sent as `mailgun.zk.money`. This record replaces the parent domain's `sp=reject` for this subdomain, so it must keep `p=reject` on its own. Mailgun and OnDMARC both receive aggregate and failure reports (`rua`, `ruf`, `fo=1`); `ri=3600` requests hourly aggregate reports, which receivers may ignore. [ULT-896](https://linear.app/aztec-labs/issue/ULT-896/enable-dmarc-enforcement-for-mailgunzkmoney-after-authentication) records the move from monitoring to enforcement.

From the repository root, after configuring AWS credentials:

```sh
terraform -chdir=iac/accounts/prod init
terraform -chdir=iac/accounts/prod fmt -check
terraform -chdir=iac/accounts/prod validate
terraform -chdir=iac/accounts/prod plan -input=false \
  -var 'slack_alerts_workspace_id=PLACEHOLDER' \
  -var 'slack_alerts_channel_id=PLACEHOLDER' \
  -out=/tmp/ult-896.tfplan
terraform -chdir=iac/accounts/prod show /tmp/ult-896.tfplan
```

The ULT-896 change updates one existing record set in place: `aws_route53_record.txt["_dmarc.mailgun"]`. If ULT-856 is already applied and the account root is otherwise reconciled, the plan reports `0 to add, 1 to change, 0 to destroy`. Inspect any other proposed changes, especially hosted-zone or DNSSEC changes, before applying the saved plan.

```sh
terraform -chdir=iac/accounts/prod apply /tmp/ult-896.tfplan
```

For the initial ULT-856 setup only: if the Mailgun records are not yet in Terraform state, the plan adds all five Mailgun record sets instead of changing one. If a Mailgun record was created manually, import it into the corresponding resource before planning.

Check the TXT records at `mailgun.zk.money`, `krs._domainkey.mailgun.zk.money`, and `_dmarc.mailgun.zk.money`, the MX record at `mailgun.zk.money`, and the CNAME at `email.mailgun.zk.money`. Then use **Verify DNS settings** in Mailgun. With `MAILGUN_DOMAIN=mailgun.zk.money`, the wallet's feedback sender uses `feedback@mailgun.zk.money`; it also requires the matching API key and `FEEDBACK_EMAIL_TO`. After a DMARC change, send a feedback email and check that the recipient's `Authentication-Results` header shows `dmarc=pass` with SPF or DKIM passing for exactly `mailgun.zk.money`.

## Cloud console DNS

The staff console for zk.money error reports (`aztec-labs-eng/cloud-console`) runs in the staging account `482881544723` (`iac/accounts/staging/cloud-console.tf`), but its host name is in this account's `zk.money` zone. This root is the only Terraform owner of the console's DNS records. The console's own Terraform uses `dns_mode = "external"` and writes no DNS record, and the console roles have no Route 53 access. Do not delegate the console host name to the staging account. The host must be a name in the `zk.money` zone itself, not under `staging`, `oxide` or `preview`: this zone delegates those names, so resolvers would not read records for them here, and ACM could not validate the certificates.

Two kinds of records go in `dns.tf`, with names relative to the zone:

- Certificate validation. The certificate owner requests the console's two certificates in the staging account: `eu-west-2` for the ALB and `us-east-1` for CloudFront. ACM shows a validation CNAME record for each certificate. Add each record to `cname_records`, with the value that ACM shows; a record that both certificates list is added once. Apply before the console bootstrap. ACM issues the certificates after the records resolve, and renews them only while the records stay in place.
- Aliases. After the account administrator creates the console's CloudFront distribution (`iac/accounts/staging/README.md`, "Enable and hand off", step 5), that administrator reads `terraform output -json dns` in the console's `infra/console` and gives `host`, `alias_name` (the distribution domain) and `ipv6_enabled` to the DNS owner; the console state is in the staging account. Add the host with the value `alias_name` to `a_alias_records` and, when `ipv6_enabled` is `true`, to `aaaa_alias_records`. The console distribution enables IPv6, so it needs both. The existing alias resources use CloudFront's zone ID and accept a distribution in another account.

For example, if the selected host were `console.zk.money`, both alias maps would get this entry, with the real distribution domain:

```hcl
"console" = "<alias_name from terraform output -json dns>"
```

Plan and apply this root as described above; the plan should only add the new record sets. Then check that `dig +short A <host>` and `dig +short AAAA <host>` return addresses. The console's enabled deployment runs an edge check against the host, so the aliases must resolve before the console manifest enables tasks. If the console's distribution is replaced, its domain changes and both entries must be updated.

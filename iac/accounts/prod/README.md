# Production account infrastructure

This Terraform root owns the `zk.money` public hosted zone, DNSSEC, and the production deployment role. Apply it from a workstation with access to the existing zone and the S3 state configured in `main.tf`. CI validates this root but does not plan or apply it.

## Mailgun DNS

[ULT-856](https://linear.app/aztec-labs/issue/ULT-856/finish-mailgun-domain-setup) configures `mailgun.zk.money` with SPF, DKIM, MX, a tracking CNAME, and DMARC. The two priority-10 MX destinations share one record set. The three TXT record sets use TTL 60; MX and CNAME use TTL 300.

The issue screenshot truncates the DKIM key and DMARC reporting address. Copy the complete, unquoted TXT values from Mailgun's domain settings into `TF_VAR_mailgun_dkim_record` and `TF_VAR_mailgun_dmarc_record`, or provide the equivalent Terraform variables in a local variable file. Both inputs are required for every plan or apply of this root. They are public DNS values, not API credentials. Terraform splits long values into quoted strings within a single TXT record.

From the repository root, after setting the variables and AWS credentials:

```sh
terraform -chdir=iac/accounts/prod init
terraform -chdir=iac/accounts/prod fmt -check
terraform -chdir=iac/accounts/prod validate
terraform -chdir=iac/accounts/prod plan -input=false -out=/tmp/ult-856.tfplan
terraform -chdir=iac/accounts/prod show /tmp/ult-856.tfplan
```

For an existing, reconciled account root, the Mailgun change adds five record sets. Inspect any other proposed changes, especially hosted-zone or DNSSEC changes, before applying the saved plan. If a Mailgun record was created manually, import it into the corresponding resource before planning.

```sh
terraform -chdir=iac/accounts/prod apply /tmp/ult-856.tfplan
```

Check the TXT records at `mailgun.zk.money`, `krs._domainkey.mailgun.zk.money`, and `_dmarc.mailgun.zk.money`, the MX record at `mailgun.zk.money`, and the CNAME at `email.mailgun.zk.money`. Then use **Verify DNS settings** in Mailgun. With `MAILGUN_DOMAIN=mailgun.zk.money`, the wallet's feedback sender uses `feedback@mailgun.zk.money`; it also requires the matching API key and `FEEDBACK_EMAIL_TO`.

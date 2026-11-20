# static-sites

One Terraform root for staging and production static hosting. Each environment has a separate AWS account and backend state. The provider account guard rejects mismatched credentials. Supply the backend bucket and key at initialization, matching `iac/zkmoney-app`.

| Environment | AWS profile | State bucket | State key |
| --- | --- | --- | --- |
| staging | `zkmoney-staging` | `obsidion-tfstate-staging` | `iac/envs/staging/static-sites/terraform.tfstate` |
| prod | `zkmoney-prod` | `obsidion-tfstate-prod` | `iac/envs/prod/static-sites/terraform.tfstate` |

## Auth hosting

Auth is production-only. A staging plan checks the shared configuration and proposes no auth resources. Production composes `../modules/lib/static-site` with `obsidion-prod-auth-web`, the `auth.zk.money` alias, and a dedicated DNS-validated certificate in `us-east-1`.

Terraform owns hosting infrastructure only: the private versioned bucket, CloudFront distribution, certificate, response headers, and destination facts. Apply the entire root locally with one plan and one apply per environment, matching `iac/apex`. There are no per-site roots, states, or targeted applies. Site files are published separately after human approval; Terraform never owns S3 objects. The response policy preserves public CORS and HSTS headers.

The `auth_web` output exposes the production bucket and distribution details, or null in staging. Facts are `/obsidion/prod/facts/static-sites/auth-web/{bucket,distribution-id,distribution-domain}`. Marketing remains in `../apex` until separately migrated.

## Plan checks

```sh
cd iac/static-sites
export AWS_PROFILE=zkmoney-staging TF_DATA_DIR=.terraform-staging
terraform init \
  -backend-config=bucket=obsidion-tfstate-staging \
  -backend-config=key=iac/envs/staging/static-sites/terraform.tfstate \
  -lockfile=readonly
terraform plan -var environment=staging -out=staging.tfplan
```

Production uses `environment=prod`, the production bucket and key above, matching credentials, and `TF_DATA_DIR=.terraform-prod`. Plan and apply the complete root locally as one operation; no site requires its own apply. Later content releases publish all hosted sites without running Terraform. CI validates the root through `.github/scripts/tf-check.sh`; `iac/scripts/lock-providers.sh` maintains its provider lock.

## Production cutover

Before merging the hosting configuration removal, pause the auth project's existing Git auto-deploy integration while keeping its current deployment serving. Otherwise an automatic deployment could remove the extensionless files' JSON headers before DNS moves.

Apply the complete production static-sites root locally once. For the initial auth cutover, build and publish the files locally with the reviewed scripts and matching production SSO credentials before applying the account root: that account apply both provisions the publisher role and changes the auth CNAME. Later content releases use the approved workflow. Before DNS changes, verify its CloudFront HTTPS endpoint returns both well-known documents with their exact source JSON and `application/json`, HTTP 200, no redirects or login gate, and an error for missing files. Then review and apply `../accounts/prod`: its existing `auth` CNAME switches to the distribution-domain fact without replacing the record type. The account root must not be applied before that fact exists.

After propagation, verify `https://auth.zk.money/.well-known/webauthn` and the physical-provider flows in `docs/account/web-passkey-rps.md`. Disable the old hosting integration only after acceptance; retain its deployment and the recorded DNS target through the rollback window. Content rollback republishes a prior approved build or restores previous S3 object versions and invalidates the distribution. A hosting rollback restores the recorded CNAME target through the account-root owner.

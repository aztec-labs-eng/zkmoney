# static-sites

One Terraform root for staging and production static hosting. Each environment has a separate AWS account and backend state. Provider and backend account guards reject mismatched credentials.

| Environment | AWS profile | Backend config | State bucket | State key |
| --- | --- | --- | --- | --- |
| staging | `zkmoney-staging` | `staging.s3.tfbackend` | `obsidion-tfstate-staging` | `iac/envs/staging/static-sites/terraform.tfstate` |
| prod | `zkmoney-prod` | `prod.s3.tfbackend` | `obsidion-tfstate-prod` | `iac/envs/prod/static-sites/terraform.tfstate` |

## Auth hosting

Auth is production-only. A staging plan checks the shared configuration and proposes no auth resources. Production composes `../modules/lib/static-site` with `obsidion-prod-auth-web`, the `auth.zk.money` alias, and a dedicated DNS-validated certificate in `us-east-1`.

Terraform publishes the committed blank page, favicon, and hidden `.well-known/webauthn` document directly, including explicit content types and revalidatable cache metadata. Uploads wait for the versioned host to be ready; publication facts wait for the objects. The response policy preserves public CORS and HSTS headers. No separate build, artifact, publisher identity, or deployment workflow is required for these three static files. Content changes are reviewed Terraform changes.

The `auth_web` output exposes the production bucket and distribution details, or null in staging. Facts are `/obsidion/prod/facts/static-sites/auth-web/{bucket,distribution-id,distribution-domain}`. Marketing remains in `../apex`.

## Plan checks

```sh
cd iac/static-sites
export AWS_PROFILE=zkmoney-staging TF_DATA_DIR=.terraform-staging
terraform init -backend-config=staging.s3.tfbackend -lockfile=readonly
terraform plan -var environment=staging -out=staging.tfplan
```

Production uses `environment=prod`, `prod.s3.tfbackend`, matching credentials, and `TF_DATA_DIR=.terraform-prod`; planning follows the production release policy. CI validates the root through `.github/scripts/tf-check.sh`; `iac/scripts/lock-providers.sh` maintains its provider lock.

## Production cutover

Apply the production static-sites root first. Before DNS changes, verify its CloudFront HTTPS endpoint returns the exact source JSON, `application/json`, HTTP 200, no redirects or login gate, and an error for missing files. Then review and apply `../accounts/prod`: its existing `auth` CNAME switches to the distribution-domain fact without replacing the record type. The account root must not be applied before that fact exists.

After propagation, verify `https://auth.zk.money/.well-known/webauthn` and the physical-provider flows in `docs/account/web-passkey-rps.md`. Disable the old hosting integration only after acceptance; retain its deployment and the recorded DNS target through the rollback window. Content rollback restores a previous S3 object version; revalidation avoids a separate invalidation step. A hosting rollback restores the recorded CNAME target through the account-root owner.

# envs/dev

**Cheap internal box.** Single-VM compose host on AWS, deployed via SSM. Production-shape work
(ECS / RDS / ALB / EventBridge) lives in `envs/staging/`.

Network: typically points at the Aztec testnet, but the deployment shape is the dev shape regardless
of network. Don't conflate the two.

Region: `eu-west-2` (London). Locked in — providers.tf, the deploy workflow's SSM Parameter Store
fetch, and the dev-host module's instance-profile ARN scope all assume it. The aliased
`aws.us_east_1` provider exists for the CloudFront ACM cert only (CloudFront mandates us-east-1
certs regardless of the primary region).

## What this manages

- The dev host EC2 instance (Ubuntu 22.04, t3.large, EIP-attached) plus its instance profile and
  SSM-only security group. See `iac/modules/dev-host/`.
- SSM Parameter Store entries under `/obsidion/dev/*` — one SecureString
  parameter per env-var (shells only — values pasted in via the AWS console
  or `aws ssm put-parameter --overwrite`).
- GitHub Actions OIDC role (`github-actions-dev`) trusted by the `dev` GitHub Environment
  (`sub` claim suffix `environment:dev`, not branch-keyed — branch eligibility is controlled by
  the environment's deployment-branch policy in repo Settings → Environments → dev). Scoped to
  `ssm:SendCommand` on the dev instance, `ssm:GetParameter*` on `/obsidion/dev/*`, plus
  `s3:PutObject` + `cloudfront:CreateInvalidation` on the address-registry bucket and
  distribution.
- One CloudFront distribution fronting five public services (`email`, `paylink`, `ens`, `fees`,
  `sender-discovery`), an ACM cert in us-east-1 covering `*.<dev_zone>`, and Route 53 alias
  records for each.
- A second, **dedicated** CloudFront distribution + S3 bucket for the contract address registry.
  Reuses the same wildcard cert. Aliased at `addresses.<dev_zone>`. Written to by the
  `deploy-contracts-dev.yml` workflow.

## What this does not manage

- The dev DNS hosted zone itself. Created out-of-band — see Phase 0.

## Phase 0 — DNS delegation (one-time, before any apply)

The dev zone is `dev.zk.money`. The parent zone (`zk.money`) lives in a separate AWS account; the
dev tier needs a delegated subzone in the dev account.

1. In the **dev account** (Route 53 is global, but pick the right account), create the hosted zone:

   ```sh
   aws route53 create-hosted-zone \
     --name dev.zk.money \
     --caller-reference "$(date +%s)"
   ```

   Note the four NS records the new zone publishes.

2. In the **parent account** (where `zk.money` is hosted), add an `NS` record for `dev.zk.money`
   pointing at those four NS values.
3. Wait for propagation, confirm:

   ```sh
   dig NS dev.zk.money +short
   ```

   The dev account's NS records should appear.

The Terraform here expects the hosted zone to exist; it does NOT create it (creating + delegating in
the same apply is awkward because the parent account is separate). The zone ID is discovered at plan
time via a `data "aws_route53_zone"` lookup keyed on `var.dev_zone`, so the operator doesn't need to
capture or paste it.

## Apply

```sh
cd iac/envs/dev
cp terraform.tfvars.example terraform.tfvars
# Edit terraform.tfvars (aws_region, github_repo, dev_zone)

terraform init
terraform apply -target=module.secrets    # create empty SSM parameter shells (per-key)
# → Populate values via the AWS console or `aws ssm put-parameter --overwrite ...`.
#   See iac/docs/dev-deploy-runbook.md for the full operator runbook.

terraform apply                            # OIDC role + dev host + ACM + CloudFront + Route 53
```

ACM DNS validation is fully automated — Terraform creates the validation records in the same apply
that creates the cert. The CloudFront distribution deployment can take 5-10 minutes;
`terraform apply` blocks on it.

After apply:

- Paste `terraform output oidc_role_arn` into the GitHub Actions repo secret `AWS_DEPLOY_ROLE_DEV`.
- Paste `terraform output dev_instance_id` into the GitHub Actions repo variable `DEV_INSTANCE_ID`.
- Paste `terraform output address_registry_bucket_name` into the GitHub Actions `dev` environment
  variable `OBSIDION_REGISTRY_BUCKET`.
- Paste `terraform output address_registry_distribution_id` into the GitHub Actions `dev`
  environment variable `OBSIDION_REGISTRY_DISTRIBUTION_ID`.

## First deploy

No manual host bootstrap. The `deploy-backend-dev.yml` workflow clones the repo on its first run
using the per-run `GITHUB_TOKEN` (scoped `contents: read`, expires when the workflow ends). The
token is passed to the host via SSM SendCommand and applied as a `http.extraheader` on the single
git invocation — it is never persisted to `.git/config`. Subsequent runs fetch the same way.

## Smoke test

After `deploy-backend-dev.yml` runs successfully:

```sh
ZONE=dev.zk.money

curl https://addresses.$ZONE/addresses/latest.json  # dedicated registry: { "version": "x.y.z" }
curl https://email.$ZONE/health                     # email-registry HTTP
curl https://paylink.$ZONE/                         # paylink-storage
curl https://ens.$ZONE/health                       # ens-gateway
curl https://fees.$ZONE/health                      # fees
curl https://sender-discovery.$ZONE/health          # sender-discovery
```

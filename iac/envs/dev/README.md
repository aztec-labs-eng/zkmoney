# envs/dev

**Cheap internal box.** Single-VM compose host on AWS, deployed via SSM. This
is the dev tier: the dossier's "stop running services in tmux" upgrade,
nothing more. Production-shape work (ECS / RDS / ALB / EventBridge) lives in
`envs/staging/`.

Network: typically points at the Aztec testnet, but the deployment shape is
the dev shape regardless of network. Don't conflate the two.

Region: `eu-west-2` (London). Locked in — providers.tf, the deploy
workflow's Secrets Manager fetch, and the dev-host module's instance-profile
ARN scope all assume it. The aliased `aws.us_east_1` provider exists for
the CloudFront ACM cert only (CloudFront mandates us-east-1 certs
regardless of the primary region).

## What this manages

- The dev host EC2 instance (Ubuntu 22.04, t3.medium, EIP-attached) plus its
  instance profile and SSM-only security group. See
  `iac/modules/dev-host/`.
- AWS Secrets Manager entries under `zk_money/dev/*` (shells only — values
  pasted in via the AWS console).
- GitHub Actions OIDC role (`github-actions-dev`) trusted to assume from
  `alpha` and `main`; scoped to `ssm:SendCommand` on the dev instance and
  read on `zk_money/dev/*` secrets.
- One CloudFront distribution fronting all six public services, an ACM cert
  in us-east-1 covering `*.<dev_zone>`, and Route 53 alias records for
  `email`, `paylink`, `ens`, `fees`, `sender-discovery`, and `addresses`.

## What this does not manage

- The dev DNS hosted zone itself. Created out-of-band — see Phase 0.
- The address-registry S3 bucket (dossier A.4). Lives in `envs/staging/` —
  the public registry is a production-shape concern.

## Phase 0 — DNS delegation (one-time, before any apply)

The parent zone (`obsidion.xyz` or `zk.money`) lives in a separate AWS
account; the dev tier needs a delegated subzone in the dev account.

1. Decide `dev.obsidion.xyz` vs `dev.zk.money`.
2. In the **dev account** (eu-west-2 region context — Route 53 is global,
   but pick the right account), create the hosted zone:

   ```sh
   aws route53 create-hosted-zone \
     --name dev.obsidion.xyz \
     --caller-reference "$(date +%s)"
   ```

   Note the four NS records the new zone publishes.
3. In the **parent account**, add an `NS` record for `dev.obsidion.xyz`
   pointing at those four NS values.
4. Wait for propagation, confirm:

   ```sh
   dig NS dev.obsidion.xyz +short
   ```

   The dev account's NS records should appear.
5. Capture the dev hosted zone ID and paste it into
   `terraform.tfvars` as `dev_zone_route53_zone_id`.

The Terraform here expects the hosted zone to exist; it does NOT create it
(creating + delegating in the same apply is awkward because the parent
account is separate).

## Apply

```sh
cd iac/envs/dev
cp terraform.tfvars.example terraform.tfvars
# Edit terraform.tfvars (aws_region, github_repo, dev_zone, dev_zone_route53_zone_id)

terraform init
terraform apply -target=module.secrets    # create empty secret bundles
# → Populate Secrets Manager values via the AWS console / CLI (--region eu-west-2).
#   See backend-dossier-alpha/17-dev-path-validation.md §3 for required keys per bundle.

terraform apply                            # OIDC role + dev host + ACM + CloudFront + Route 53
```

ACM DNS validation is fully automated — Terraform creates the validation
records in the same apply that creates the cert. The CloudFront distribution
deployment can take 5-10 minutes; `terraform apply` blocks on it.

After apply:

- Paste `terraform output oidc_role_arn` into the GitHub Actions repo secret
  `AWS_DEPLOY_ROLE_DEV`.
- Paste `terraform output dev_instance_id` into the GitHub Actions repo
  variable `DEV_INSTANCE_ID`.

## First-boot clone

The `obsidion-wallet` repo is private; cloud-init installs Docker and tooling
but does **not** clone the repo (org auth shape doesn't belong in
cloud-init). After first apply:

```sh
aws ssm start-session --target $(terraform output -raw dev_instance_id) --region eu-west-2

# Inside the session:
sudo -u ubuntu git clone https://<token>@github.com/obsidionlabs/obsidion-wallet.git \
  /home/ubuntu/obsidion-wallet
cd /home/ubuntu/obsidion-wallet
sudo -u ubuntu git checkout alpha
```

Subsequent deploys go through the `deploy-backend-dev.yml` workflow's
`git fetch && git checkout` path, which assumes the repo is already cloned
with credentials.

## Smoke test

After `deploy-backend-dev.yml` runs successfully:

```sh
ZONE=dev.obsidion.xyz   # or whichever you picked

curl https://addresses.$ZONE/                # JSON of deployed contracts
curl https://email.$ZONE/health              # email-registry HTTP
curl https://paylink.$ZONE/                  # paylink-storage
curl https://ens.$ZONE/health                # ens-gateway
curl https://fees.$ZONE/health               # fees
curl https://sender-discovery.$ZONE/health   # sender-discovery
```

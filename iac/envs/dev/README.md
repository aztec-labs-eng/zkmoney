# envs/dev

**Cheap internal box.** Single-VM compose host on AWS, deployed via SSM. This
is the dev tier: the dossier's "stop running services in tmux" upgrade,
nothing more. Production-shape work (ECS / RDS / ALB / EventBridge) lives in
`envs/staging/`.

Network: typically points at the Aztec testnet, but the deployment shape is
the dev shape regardless of network. Don't conflate the two.

Region: `eu-west-2` (London). Locked in — providers.tf, the deploy
workflow's Secrets Manager fetch, and any future CloudFront/ACM wiring all
assume it.

## What this manages

- The dev host EC2 instance (Ubuntu 22.04, t3.medium, EIP-attached) plus its
  instance profile and SSM-only security group. See
  `iac/modules/dev-host/`.
- AWS Secrets Manager entries under `zk_money/dev/*` (shells only — values
  pasted in via the AWS console).
- GitHub Actions OIDC role (`github-actions-dev`) trusted to assume from
  `alpha` and `main`; scoped to `ssm:SendCommand` on the dev instance and
  read on `zk_money/dev/*` secrets.

## What this does not manage

- The address-registry S3 bucket (dossier A.4). Lives in `envs/staging/` —
  the public registry is a production-shape concern, not a dev-tier concern.
- TLS at the edge (CloudFront + ACM + Route 53). Lands in PR 10 alongside
  the `aws.us_east_1` provider alias for the cert.

## Apply

```sh
cd iac/envs/dev
cp terraform.tfvars.example terraform.tfvars
# Edit terraform.tfvars (aws_region, github_repo)

terraform init
terraform apply -target=module.secrets    # create empty secret bundles
# → Populate Secrets Manager values via the AWS console / CLI (--region eu-west-2).
#   See backend-dossier-alpha/17-dev-path-validation.md §3 for required keys per bundle.

terraform apply                            # create OIDC role + dev host
```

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

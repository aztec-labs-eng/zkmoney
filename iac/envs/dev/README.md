# envs/dev

**Cheap internal box.** Single-VM compose host on AWS, deployed via SSM. This
is the dev tier: the dossier's "stop running services in tmux" upgrade,
nothing more. Production-shape work (ECS / RDS / ALB / EventBridge) lives in
`envs/staging/`.

Network: typically points at the Aztec testnet, but the deployment shape is
the dev shape regardless of network. Don't conflate the two.

## What this manages

- AWS Secrets Manager entries under `zk_money/dev/*` (shells only — values
  pasted in via the AWS console).
- GitHub Actions OIDC role (`github-actions-dev`) trusted to assume from
  `alpha` and `main`; scoped to `ssm:SendCommand` on the dev instance and
  read on `zk_money/dev/*` secrets.

## What this does not manage

- The EC2 instance itself. Provisioned out-of-band; instance ID is passed in
  as `dev_instance_id`.
- The address-registry S3 bucket (dossier A.4). Lives in `envs/staging/` —
  the public registry is a production-shape concern, not a dev-tier concern.

## Apply

```sh
cd iac/envs/dev
cp terraform.tfvars.example terraform.tfvars
# Edit terraform.tfvars

terraform init
terraform apply -target=module.oidc       # bootstrap order: role first
terraform apply -target=module.secrets    # then create secret shells
terraform apply                            # everything else
```

After apply, paste `terraform output oidc_role_arn` into the GitHub Actions
repo secret `AWS_DEPLOY_ROLE_DEV`.

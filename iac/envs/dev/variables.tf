variable "aws_region" {
  description = "Primary region. eu-west-2 (London) is the locked-in dev-tier region; flip with care — providers.tf, the compose-env Secrets Manager region, and any future CloudFront/ACM wiring all assume it."
  type        = string
  default     = "eu-west-2"
}

variable "github_repo" {
  description = "owner/name."
  type        = string
}

variable "oidc_provider_arn" {
  description = "ARN of the existing GitHub OIDC provider in this AWS account. If null, the role module will create one."
  type        = string
  default     = null
}

variable "dev_host_instance_type" {
  description = "EC2 instance type. Fixed-performance, not burstable: the image build is a sustained 15-20min compile, and a t3's CPU credits run out partway through and throttle it to baseline. Must stay x86_64 — the ECS modules pin cpu_architecture = X86_64, so images built here on Graviton would be refused by Fargate."
  type        = string
  default     = "m7i.xlarge"
}

variable "dev_host_root_volume_size" {
  description = "Root volume size (GB). Holds OS + cloned repo + ~/.aztec + node_modules; pgdata + Docker layers live on the separate data volume."
  type        = number
  default     = 100
}

variable "dev_host_data_volume_size" {
  description = "Persistent EBS data volume size (GB) for the dev compose host. Mounted at /mnt/data, used as Docker's data-root; survives instance replacement so pgdata + image cache persist across instance-type / AMI changes."
  type        = number
  default     = 50
}

variable "dev_zone" {
  description = "Apex of the dev DNS zone (locked to `dev.zk.money`). The hosted zone is created out-of-band with NS delegation from the parent account (see README, Phase 0); Terraform discovers its zone ID via a data source, so no zone-ID input is required."
  type        = string
}

# ─── Address registry ───────────────────────────────────────────────────────

variable "address_registry_bucket_name" {
  description = "Globally-unique S3 bucket name for the dedicated dev contract address registry (e.g. `obsidion-address-registry-dev`). The dev tier's CloudFront alias `addresses.<dev_zone>` points at the distribution fronting this bucket."
  type        = string
}

# ─── Contracts artifact cache ────────────────────────────────────────────────

variable "contracts_artifacts_bucket_name" {
  description = "Globally-unique S3 bucket name for the contracts artifact cache (e.g. `obsidion-contracts-artifacts-dev`). Holds content-addressed tarballs of compiled Noir artifacts so deploy-backend-dev can skip `nargo compile` on the host when contracts inputs are unchanged."
  type        = string
}

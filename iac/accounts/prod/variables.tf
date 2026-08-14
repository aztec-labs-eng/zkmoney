variable "aws_region" {
  description = "Primary region for the provider session. Route 53/IAM are global or region-fixed per resource; only the DNSSEC KMS key is region-pinned (us-east-1, via the aliased provider)."
  type        = string
  default     = "eu-west-2"
}

variable "domain_name" {
  description = "Apex domain for the public hosted zone."
  type        = string
  default     = "zk.money"
}

variable "github_repo" {
  description = "GitHub repo (owner/name) allowed to assume the core-infra OIDC roles."
  type        = string
  default     = "aztec-labs-eng/obsidion-wallet"
}

variable "desktop_downloads_bucket_name" {
  description = "Globally-unique S3 bucket name for the desktop download CDN (the bucket itself lives in iac/desktop-deployment, applied as prod; this root only needs the name to build a deterministic ARN for the publish role's policy). Must match what that root resolves desktop_downloads_bucket_name to."
  type        = string
  default     = "obsidion-prod-desktop-downloads"
}

variable "desktop_downloads_distribution_id" {
  description = "CloudFront distribution id behind dl.zk.money, narrowing the publish role's cloudfront:CreateInvalidation grant to that one distribution. null — the pre-bring-up state, since the id is AWS-assigned — leaves it wildcarded across this account's distributions; set it from iac/desktop-deployment's desktop_downloads_distribution_id output after the first prod apply."
  type        = string
  default     = null
  nullable    = true
}

variable "desktop_publish_allow_latest_delete" {
  description = "Add s3:DeleteObject on desktop/latest/* to the publish role. Needed only if the publish workflow mirrors with `aws s3 sync --delete`; without it, a file that disappears between releases lingers in the mirror. Default false keeps the role write-only. The versioned prefix is never deletable either way."
  type        = bool
  default     = false
}

variable "oidc_provider_arn" {
  description = "Optional ARN override for the GitHub OIDC provider. Default (null) looks it up via data source — it already exists in this account (envs/prod's admin role uses the same one)."
  type        = string
  default     = null
}

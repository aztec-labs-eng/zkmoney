# Operator knobs. Environment identity (account, zone, bucket name) is derived in environment.tf,
# not set here.

variable "aws_region" {
  description = "Region the download bucket lives in. CloudFront and ACM are global/us-east-1 regardless. Must match the publish workflow's DESKTOP_CDN_AWS_REGION; changing it after bring-up replaces the bucket."
  type        = string
  default     = "eu-west-2"
}

variable "aws_profile" {
  description = "AWS profile. Null uses the ambient credential chain (env / SSO / IMDS) — CI never sets it."
  type        = string
  default     = null
}

variable "publish_dns" {
  description = "Create the public dl.<zone> A/AAAA alias records. Default true. Set false for a bring-up that must not be publicly discoverable — the distribution still serves on its *.cloudfront.net domain, and the ACM cert is issued regardless (visible in CT logs)."
  type        = bool
  default     = true
}

variable "desktop_downloads_bucket_name" {
  description = "Globally-unique S3 bucket name. null derives obsidion-<environment>-desktop-downloads. Whatever this resolves to must match the publish role's bucket name in the matching account root (iac/accounts/prod, iac/accounts/nonprod) — those scope the role by bucket name, not by a cross-root state read."
  type        = string
  default     = null
  nullable    = true
}

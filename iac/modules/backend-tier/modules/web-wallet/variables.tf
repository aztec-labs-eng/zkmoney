variable "bucket_name" {
  description = "S3 bucket name. Must be globally unique."
  type        = string
}

variable "aliases" {
  description = "CNAMEs for the CloudFront distribution (e.g. [\"wallet.zk.money\"]). The alias is the passkey RP ID — permanent once users onboard. Empty = default *.cloudfront.net domain."
  type        = list(string)
  default     = []
}

variable "preview_wildcard_alias" {
  description = "Wildcard CNAME (e.g. \"*.staging.zk.money\") on the shared PR-preview distribution. The viewer-request function maps wallet-pr-<n>.<zone> to the previews/wallet-pr-<n>/ bucket prefix. Null disables previews."
  type        = string
  default     = null
}

variable "acm_certificate_arn" {
  description = "ACM cert ARN in us-east-1 (CloudFront requirement). Required when aliases or preview_wildcard_alias is non-empty."
  type        = string
  default     = null
}

variable "secrets_path_prefix" {
  description = "SSM path prefix of the tier's web-wallet/ bundle (service-secret path_prefix). The proxy Lambda loads its route table and header values from it at runtime."
  type        = string
}

variable "runtime_secret_arns" {
  description = "SSM parameter ARNs the proxy Lambda role can read (service-secret arn_pattern + path_arn — GetParametersByPath authorizes against the bare path, which /* does not match)."
  type        = list(string)
}

variable "proxy_lambda_zip_path" {
  description = "Pre-built proxy Lambda zip. Stub-zip-friendly for first bring-up — lib/lambda-function ignore_changes on the zip attrs, so the publish script's update-function-code owns the real code post-bring-up."
  type        = string
}

variable "tags" {
  description = "Tags applied to bucket, function, and distribution."
  type        = map(string)
  default     = {}
}

variable "web_acl_arn" {
  description = "CLOUDFRONT-scoped WAFv2 ACL applied to both distributions. WAF evaluates every viewer request, cache hits included, so this scales with asset traffic. Null = none."
  type        = string
  default     = null
}

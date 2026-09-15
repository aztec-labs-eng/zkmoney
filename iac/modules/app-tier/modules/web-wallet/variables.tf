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

variable "campaign_origin" {
  description = "Origin of the launch campaign allowed to frame /bridge.html (e.g. \"https://launch.staging.zk.money\"): adds a /bridge.html behavior whose frame-ancestors admits this origin and its *.<host> PR previews, and exempts that path from basic auth on the canonical host and on wallet-pr-<n> preview hosts. Needs exactly one alias. Null = no bridge behavior, everything DENY."
  type        = string
  default     = null

  validation {
    condition     = var.campaign_origin == null || can(regex("^https://[a-z0-9.-]+(:[0-9]+)?$", var.campaign_origin))
    error_message = "campaign_origin must be a bare https origin (scheme + host, no path or trailing slash): it is written into a frame-ancestors directive verbatim."
  }
}

variable "basic_auth_required" {
  description = "Answer 503 until the KeyValueStore basic-auth key exists. Set false only after review for intentional public access; an existing key continues to enforce auth. Preview hosts ignore this: they always require the preview-basic-auth key (basic-auth while that still exists)."
  type        = bool
  default     = true
  nullable    = false
}

variable "web_acl_arn" {
  description = "WAFv2 web ACL ARN for the canonical distribution. The preview distribution stays unattached."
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

variable "svc_proxy_subnet_ids" {
  description = "Private subnets for the proxy Lambda. Empty leaves it on the shared Lambda fleet, whose egress address rotates."
  type        = list(string)
  default     = []
}

variable "svc_proxy_security_group_ids" {
  description = "Security groups for the proxy Lambda. Required when svc_proxy_subnet_ids is set."
  type        = list(string)
  default     = []

  validation {
    condition     = length(var.svc_proxy_subnet_ids) == 0 || length(var.svc_proxy_security_group_ids) > 0
    error_message = "svc_proxy_subnet_ids requires svc_proxy_security_group_ids."
  }
}

variable "tags" {
  description = "Tags applied to bucket, function, and distribution."
  type        = map(string)
  default     = {}
}

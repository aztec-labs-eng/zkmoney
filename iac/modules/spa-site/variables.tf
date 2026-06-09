variable "bucket_name" {
  type        = string
  description = "S3 bucket name for the SPA build artifacts."
}

variable "aliases" {
  type        = list(string)
  description = "CloudFront aliases. v1 dev tier: [\"*.dev.zk.money\"]. Empty = use the default CloudFront cert (no custom domain)."
  default     = []
}

variable "acm_certificate_arn" {
  type        = string
  description = "us-east-1 ACM cert ARN covering the aliases. v1: the existing *.dev.zk.money wildcard cert. Ignored when aliases is empty."
  default     = ""
}

variable "web_acl_arn" {
  type        = string
  description = "Optional CloudFront WAFv2 web ACL ARN. Set block_anonymous_ips=false on it — Tor/VPN users are expected on a privacy product."
  default     = null
}

variable "gateway_origin" {
  type        = string
  description = "ens-gateway origin allowed in the CSP connect-src, e.g. https://ens.dev.zk.money."
}

variable "tags" {
  type    = map(string)
  default = {}
}

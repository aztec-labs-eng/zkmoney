variable "name" {
  description = "Distribution slug, used in origin IDs and tags."
  type        = string
}

variable "comment" {
  type    = string
  default = ""
}

variable "origin_domain_name" {
  description = "Hostname of the HTTPS origin. Works for ALB, API Gateway HTTP API, S3 website, or any HTTPS endpoint."
  type        = string
}

variable "origin_path" {
  description = "Path prefix appended to every origin request. Use for API Gateway stages (e.g. \"/prod\"). Empty = root."
  type        = string
  default     = ""
}

variable "aliases" {
  description = "Public CNAMEs (e.g. ens-gateway.staging.obsidion.xyz)."
  type        = list(string)
  default     = []
}

variable "acm_certificate_arn" {
  description = "ACM cert ARN in us-east-1 (CloudFront requirement). Required when aliases is non-empty."
  type        = string
  default     = null
}

variable "price_class" {
  description = "PriceClass_100 (US/EU only) is fine for staging. PriceClass_All for prod with global users."
  type        = string
  default     = "PriceClass_100"
}

variable "cache_ttl" {
  description = "Cache TTL bounds in seconds. Defaults are short — appropriate for an API with cacheable responses where staleness > 5 min would surprise."
  type = object({
    min     = number
    default = number
    max     = number
  })
  default = {
    min     = 0
    default = 60
    max     = 300
  }
}

variable "allowed_methods" {
  type    = list(string)
  default = ["GET", "HEAD", "OPTIONS", "POST", "PUT", "DELETE", "PATCH"]
}

variable "cached_methods" {
  type    = list(string)
  default = ["GET", "HEAD"]
}

variable "forward_query_string" {
  type    = bool
  default = true
}

variable "forward_headers" {
  description = "Headers to forward to the origin (whitelist on the origin request policy). NOT part of the cache key — including Host here is safe and recommended for ALB host-header routing because it does not fragment the cache. Keep the list short to minimize unnecessary origin variance."
  type        = list(string)
  default     = ["Authorization", "Origin"]
}

variable "origin_custom_headers" {
  description = "Optional custom headers CloudFront adds to every origin request. Use for shared-secret to lock the origin to CloudFront-only traffic."
  type = list(object({
    name  = string
    value = string
  }))
  default = []
}

variable "web_acl_arn" {
  description = "Optional WAFv2 web ACL ARN. Apply at prod minimum."
  type        = string
  default     = null
}

variable "tags" {
  type    = map(string)
  default = {}
}

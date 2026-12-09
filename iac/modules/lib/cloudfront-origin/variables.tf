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

variable "origin_read_timeout" {
  description = "Seconds CloudFront waits for the origin response (origin response timeout). Default 30; values >60 require an AWS service-quota increase, max 180."
  type        = number
  default     = 30
  # nullable=false: callers pass null to mean "use this default".
  nullable = false
}

variable "origin_path" {
  description = "Path prefix appended to every origin request. Use for API Gateway stages (e.g. \"/prod\"). Empty = root."
  type        = string
  default     = ""
}

variable "origin_protocol_policy" {
  description = "How CloudFront talks to the origin. `https-only` for ALBs / API Gateway / S3 website (the default). `http-only` for HTTP-only origins like the dev compose-on-VM tier where TLS is terminated at the edge and the origin is reached over the public internet to an EIP-bound host. `match-viewer` exists too but is rarely the right answer."
  type        = string
  default     = "https-only"
}

variable "origin_http_port" {
  description = "Port CloudFront connects to on the origin when origin_protocol_policy is `http-only` or `match-viewer`. Ignored for `https-only` origins (which always use 443). Default 80 matches the typical reverse-proxy ALB setup."
  type        = number
  default     = 80
}

variable "viewer_request_function_arn" {
  description = "Optional CloudFront Function ARN to associate at the viewer-request event (e.g. a shared-secret header gate). Null = no function attached."
  type        = string
  default     = null
}

variable "aliases" {
  description = "Public CNAMEs (e.g. account.<zone>)."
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

  # CloudFront accepts EXACTLY three sets — anything else (e.g. adding just
  # POST to [GET,HEAD,OPTIONS]) is rejected at CreateDistribution, deep into
  # a long partial apply. Catch it at plan time instead.
  validation {
    condition     = contains([2, 3, 7], length(var.allowed_methods))
    error_message = "CloudFront allows exactly [GET,HEAD], [GET,HEAD,OPTIONS], or all seven methods - no other subset (got ${length(var.allowed_methods)} methods)."
  }
}

variable "cached_methods" {
  type    = list(string)
  default = ["GET", "HEAD"]
}

variable "disable_error_caching" {
  description = "Forward repeat requests to the origin even after an error response."
  type        = bool
  default     = false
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
  default   = []
  sensitive = true
  # nullable=false: callers pass null to mean "use this default".
  nullable = false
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

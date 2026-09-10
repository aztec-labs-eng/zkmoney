variable "name" {
  description = "WebACL name. Conventionally <project>-<tier>-<scope>, e.g. obsidion-staging-regional."
  type        = string
}

variable "description" {
  type    = string
  default = ""
}

variable "scope" {
  description = "REGIONAL (ALB / API GW / App Runner) or CLOUDFRONT (CloudFront). CLOUDFRONT-scoped ACLs must be created in us-east-1."
  type        = string
  validation {
    condition     = contains(["REGIONAL", "CLOUDFRONT"], var.scope)
    error_message = "scope must be REGIONAL or CLOUDFRONT."
  }
}

variable "rate_limit_per_5min" {
  description = "Per-IP request limit over this module's 300-second evaluation window; enforcement is approximate. 2000 = ~7 RPS sustained per IP."
  type        = number
  default     = 2000
  nullable    = false
  validation {
    condition     = var.rate_limit_per_5min >= 10 && var.rate_limit_per_5min <= 2000000000 && floor(var.rate_limit_per_5min) == var.rate_limit_per_5min
    error_message = "rate_limit_per_5min must be an integer between 10 and 2000000000."
  }
}

variable "count_mode" {
  description = "Count every managed rule and the rate rule for rollout. Individual overrides keep evaluation running through the whole managed group."
  type        = bool
  default     = false
  nullable    = false
}

variable "managed_rule_overrides" {
  description = "Managed group name to rule names permanently forced to Count, including after count_mode is disabled."
  type        = map(list(string))
  default     = {}
}

variable "rate_limit_uri_regex" {
  description = "Optional regex matching viewer URI paths counted by the rate rule, before CloudFront rewrites. Null counts all paths."
  type        = string
  default     = null
  validation {
    condition     = var.rate_limit_uri_regex == null ? true : length(var.rate_limit_uri_regex) > 0 && length(var.rate_limit_uri_regex) <= 512
    error_message = "rate_limit_uri_regex must be null or a nonempty regex of at most 512 characters."
  }
}

variable "rate_limit_additional_host_path" {
  description = "Additional host/path pair sharing the rate budget with rate_limit_uri_regex. Host is matched exactly, case-insensitively. Null adds no alternative."
  type = object({
    host      = string
    uri_regex = string
  })
  default = null
  validation {
    condition = var.rate_limit_additional_host_path == null ? true : (
      length(var.rate_limit_additional_host_path.host) > 0 &&
      length(var.rate_limit_additional_host_path.uri_regex) > 0 &&
      length(var.rate_limit_additional_host_path.uri_regex) <= 512
    )
    error_message = "rate_limit_additional_host_path requires a host and a nonempty URI regex of at most 512 characters."
  }
}

variable "sampled_requests_enabled" {
  description = "Enable request samples. Logging redaction does NOT protect samples; disable when requests carry credentials."
  type        = bool
  default     = true
}

variable "log_retention_days" {
  description = "CloudWatch log retention; null disables logging. redacted_headers and the query string are redacted."
  type        = number
  default     = null
}

variable "redacted_headers" {
  description = "Request headers redacted from WAF logs. Lower case; the query string is always redacted."
  type        = list(string)
  default     = ["authorization", "cookie"]
  validation {
    condition     = alltrue([for h in var.redacted_headers : h == lower(h) && length(h) > 0])
    error_message = "redacted_headers must be nonempty lower-case header names."
  }
}

variable "geo_blocked_countries" {
  description = "ISO 3166-1 alpha-2 country codes refused with 403 (or counted, see geo_enforce). Empty adds no geo rule."
  type        = list(string)
  default     = []
  validation {
    condition     = alltrue([for c in var.geo_blocked_countries : can(regex("^[A-Z]{2}$", c))])
    error_message = "geo_blocked_countries must be upper-case two-letter ISO 3166-1 codes."
  }
}

variable "geo_blocked_regions" {
  description = "ISO 3166-2 region codes (<country>-<region>) refused with 403 (or counted, see geo_enforce). Needs geo_blocked_countries: WAF labels regions only while a country statement runs."
  type        = list(string)
  default     = []
  validation {
    condition     = alltrue([for r in var.geo_blocked_regions : can(regex("^[A-Z]{2}-[A-Z0-9]{1,3}$", r))])
    error_message = "geo_blocked_regions must be ISO 3166-2 codes such as US-NY."
  }
}

variable "geo_enforce" {
  description = "Block geo matches; false counts them. count_mode does not apply to the geo rules."
  type        = bool
  default     = false
  nullable    = false
}

variable "geo_block_body" {
  description = "Response body returned to a blocked viewer. Browser edges pass geo-policy's block_page; API edges keep this default."
  type        = string
  default     = "Not available in your region."
  nullable    = false
  validation {
    # Characters, not bytes: a non-ASCII body must stay further under the 10,240-byte cap.
    condition     = length(var.geo_block_body) > 0 && length(var.geo_block_body) <= 10240
    error_message = "geo_block_body must be 1-10240 characters; WAF caps a custom response body at 10,240 bytes."
  }
}

variable "geo_block_content_type" {
  description = "Content-Type of geo_block_body. WAF accepts only these three."
  type        = string
  default     = "TEXT_PLAIN"
  nullable    = false
  validation {
    condition     = contains(["TEXT_PLAIN", "TEXT_HTML", "APPLICATION_JSON"], var.geo_block_content_type)
    error_message = "geo_block_content_type must be TEXT_PLAIN, TEXT_HTML or APPLICATION_JSON."
  }
}

variable "block_anonymous_ips" {
  description = "Apply AWSManagedRulesAnonymousIpList. Blocks Tor exit nodes / hosting providers / known VPN ranges. Worth turning on for prod; can break legit traffic from corporate VPNs in staging."
  type        = bool
  default     = false
}

variable "alb_arn" {
  description = "ARN of an ALB to attach this ACL to. Only valid when scope = REGIONAL. CloudFront attachments are wired at the distribution itself via web_acl_id."
  type        = string
  default     = null
}

variable "tags" {
  type    = map(string)
  default = {}
}

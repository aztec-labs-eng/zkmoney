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
  description = "Per-IP request limit for the host-wide blanket rule, evaluated over a 5-minute window. Tune per service traffic profile; 2000 = ~7 RPS sustained per IP."
  type        = number
  default     = 2000
}

variable "scoped_rate_rules" {
  description = "Per-route per-IP rate rules, each an AND of an exact method match and an anchored lowercase path regex (URL_DECODE then LOWERCASE are applied before matching). Priorities must sit in 50-99, between the managed groups (10-40) and the blanket rule (100). action selects count (observe-only) or block."
  type = list(object({
    name                  = string
    priority              = number
    limit                 = number
    evaluation_window_sec = optional(number, 300)
    method                = string
    path_pattern          = string
    action                = string
  }))
  default = []

  validation {
    condition     = length(var.scoped_rate_rules) <= 9
    error_message = "At most 9 scoped rules: AWS caps rate-based rules at 10 per web ACL and the blanket rule uses one slot."
  }
  validation {
    condition     = length(distinct([for r in var.scoped_rate_rules : r.name])) == length(var.scoped_rate_rules)
    error_message = "Scoped rule names must be unique."
  }
  validation {
    condition     = length(distinct([for r in var.scoped_rate_rules : r.priority])) == length(var.scoped_rate_rules)
    error_message = "Scoped rule priorities must be unique."
  }
  validation {
    condition     = alltrue([for r in var.scoped_rate_rules : r.priority >= 50 && r.priority <= 99])
    error_message = "Scoped rule priorities must be within 50-99 (managed groups own 10-40, the blanket rule owns 100)."
  }
  validation {
    condition     = alltrue([for r in var.scoped_rate_rules : r.limit >= 10])
    error_message = "WAF rate-based rules require limit >= 10."
  }
  validation {
    condition     = alltrue([for r in var.scoped_rate_rules : contains([60, 120, 300, 600], r.evaluation_window_sec)])
    error_message = "evaluation_window_sec must be one of 60, 120, 300, 600."
  }
  validation {
    condition     = alltrue([for r in var.scoped_rate_rules : contains(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"], r.method)])
    error_message = "method must be an uppercase HTTP verb."
  }
  validation {
    condition     = alltrue([for r in var.scoped_rate_rules : length(r.path_pattern) > 0])
    error_message = "path_pattern must be non-empty."
  }
  validation {
    condition     = alltrue([for r in var.scoped_rate_rules : can(regex("^[a-zA-Z0-9-]+$", r.name))])
    error_message = "Rule names must be alphanumeric/hyphen only (they feed CloudWatch metric names)."
  }
  validation {
    condition     = alltrue([for r in var.scoped_rate_rules : length(r.name) <= 128])
    error_message = "WAF rule names are limited to 128 characters."
  }
  validation {
    condition     = alltrue([for r in var.scoped_rate_rules : length("${var.name}-${r.name}") <= 128])
    error_message = "The generated metric name (<acl name>-<rule name>) is limited to 128 characters."
  }
  validation {
    condition     = alltrue([for r in var.scoped_rate_rules : contains(["count", "block"], r.action)])
    error_message = "action must be \"count\" or \"block\"."
  }
}

variable "sampled_requests_enabled" {
  description = "WAF sampled requests on the ACL and every rule. Sampled requests retain full request headers and are NOT covered by log-field redaction — disable on ACLs fronting credentialed APIs."
  type        = bool
  default     = true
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

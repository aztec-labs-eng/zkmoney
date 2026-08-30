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
  description = "Per-IP request limit per 5-minute window. WAFv2's rate limit window is fixed at 5 minutes. Tune per service traffic profile; 2000 = ~7 RPS sustained per IP."
  type        = number
  default     = 2000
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

variable "log_destination_arn" {
  description = "Log destination ARN (S3 bucket named aws-waf-logs-*, in the ACL's region). Null = no logging."
  type        = string
  default     = null
}

variable "log_redacted_headers" {
  description = "Request headers redacted from the logs — every credential header the distributions forward."
  type        = list(string)
  default     = []
}

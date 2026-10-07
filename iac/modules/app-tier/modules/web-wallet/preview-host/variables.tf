variable "bucket_name" {
  description = "S3 bucket name. Must be globally unique."
  type        = string
}

variable "wildcard_alias" {
  description = "Wildcard CNAME on the distribution (e.g. \"*.preview.zk.money\"). The viewer-request function maps wallet-pr-<n>.<zone> to previews/wallet-pr-<n>/ and launch-pr-<n>.<zone> to campaign/previews/launch-pr-<n>/, and 404s every other host."
  type        = string
}

variable "basic_auth_required" {
  description = "Answer 503 until the preview-basic-auth key exists. When false, a missing key opens both preview hosts; an existing key continues to enforce auth."
  type        = bool
  default     = true
  nullable    = false
}

variable "acm_certificate_arn" {
  description = "us-east-1 ACM cert ARN covering wildcard_alias."
  type        = string
}

variable "svc_proxy_origin_domain" {
  description = "Hostname of the tier's svc-proxy Lambda URL — the /svc/* origin, so previews carry this tier's proxy credentials."
  type        = string
}

variable "campaign_api_origin_domain" {
  description = "Hostname of the prod campaign API (e.g. \"api.launch.zk.money\"): the /api/* and /invite/* origin for launch-pr-<n> hosts. The viewer function stamps those requests with the KVS origin-secret."
  type        = string
}

variable "svc_proxy_origin_verify" {
  description = "x-origin-verify value that svc-proxy requires on origin requests."
  type        = string
  sensitive   = true
}

variable "tags" {
  description = "Tags applied to bucket, function, and distribution."
  type        = map(string)
  default     = {}
}

variable "web_acl_arn" {
  description = "CLOUDFRONT-scope WAF ACL ARN attached to the distribution; null = none."
  type        = string
  default     = null
}

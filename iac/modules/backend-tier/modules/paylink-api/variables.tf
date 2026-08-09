variable "name_prefix" {
  description = "Tier-wide resource-name prefix, e.g. obsidion-staging."
  type        = string
}

variable "alias" {
  description = "Public hostname for the paylink CloudFront distribution (e.g. paylink.staging.zk.money)."
  type        = string
}

variable "acm_certificate_arn" {
  description = "us-east-1 ACM cert covering the alias (CloudFront requirement)."
  type        = string
}

variable "web_acl_arn" {
  description = "CloudFront-scoped WAF ACL attached to the distribution."
  type        = string
}

variable "get_lambda_zip_path" {
  description = "Path to the pre-built paylink-get Lambda zip. Stub-zip-friendly for first bring-up — the lambda-function module ignore_changes on filename/source_code_hash, so CI's update-function-code owns the real code post-bring-up."
  type        = string
}

variable "store_lambda_zip_path" {
  description = "Path to the pre-built paylink-store Lambda zip. Same stub-zip semantics as get_lambda_zip_path."
  type        = string
}

variable "point_in_time_recovery" {
  description = "DynamoDB PITR. Staging default off; flip true for prod."
  type        = bool
  default     = false
}

variable "deletion_protection" {
  description = "DynamoDB deletion protection. Staging default off; flip true for prod."
  type        = bool
  default     = false
}

variable "paylink_ttl_days" {
  description = "Days before an unclaimed paylink's DynamoDB row is TTL-evicted."
  type        = string
  default     = "30"
}

variable "reserved_concurrency" {
  description = "Per-Lambda reserved concurrency — caps a request flood so it can't pin the account-wide Lambda quota or fan out into a DDB-write storm."
  type        = number
  default     = 20
}

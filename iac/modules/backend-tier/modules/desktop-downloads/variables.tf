variable "bucket_name" {
  description = "S3 bucket name. Must be globally unique."
  type        = string
}

variable "aliases" {
  description = "CNAMEs for the CloudFront distribution (e.g. [\"dl.zk.money\"]). Empty = use the default *.cloudfront.net domain."
  type        = list(string)
  default     = []
}

variable "acm_certificate_arn" {
  description = "ACM cert ARN in us-east-1 (CloudFront requirement). Required when aliases is non-empty."
  type        = string
  default     = null
}

variable "latest_ttl_seconds" {
  description = "TTL for the mutable desktop/latest* pointers, in both the cache policy and the Cache-Control the edge stamps. Long enough to absorb a download-page traffic spike, short enough that a release is visible without waiting on the publish workflow's invalidation."
  type        = number
  default     = 60
}

variable "noncurrent_version_retention_days" {
  description = "How long superseded object versions survive. Bounds the cost of versioning a bucket of ~100MB installers while leaving a rollback window on the mutable desktop/latest/ prefix."
  type        = number
  default     = 90
}

variable "tags" {
  description = "Tags applied to bucket + distribution."
  type        = map(string)
  default     = {}
}

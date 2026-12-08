variable "bucket_name" {
  description = "S3 bucket name. Must be globally unique."
  type        = string
}

variable "aliases" {
  description = "CNAMEs for the CloudFront distribution (e.g. [\"cdn.staging.zk.money\"]). Empty = use the default *.cloudfront.net domain."
  type        = list(string)
  default     = []
}

variable "acm_certificate_arn" {
  description = "ACM cert ARN in us-east-1 (CloudFront requirement). Required when aliases is non-empty."
  type        = string
  default     = null
}

variable "tags" {
  description = "Tags applied to bucket + distribution."
  type        = map(string)
  default     = {}
}

variable "cors_policy_id" {
  description = "A CloudFront response headers policy with the same CORS answer (any origin, GET/HEAD/OPTIONS) to use in place of one of this module's own. null makes one. An account holds 20 such policies, and a playground deployment with its own makes three."
  type        = string
  default     = null
}

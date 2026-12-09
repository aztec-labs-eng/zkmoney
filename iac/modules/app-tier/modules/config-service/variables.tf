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

variable "public_object_prefix" {
  description = "Prefix of keys the distribution can read; empty keeps the entire bucket readable through the distribution."
  type        = string
  default     = ""
}

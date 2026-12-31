variable "bucket_name" {
  description = "Globally unique bucket name, also used to name the CloudFront policies."
  type        = string
}

variable "aliases" {
  description = "Custom hostnames; empty uses the distribution's cloudfront.net hostname."
  type        = list(string)
  default     = []
}

variable "acm_certificate_arn" {
  description = "Validated us-east-1 ACM certificate covering every alias; managed by the caller."
  type        = string
  default     = null

  validation {
    condition = (
      length(var.aliases) == 0 ||
      can(regex("^arn:[^:]+:acm:us-east-1:[0-9]{12}:certificate/", var.acm_certificate_arn))
    )
    error_message = "Custom aliases require an ACM certificate in us-east-1."
  }
}

variable "tags" {
  description = "Tags applied to the bucket and distribution."
  type        = map(string)
  default     = {}
}

variable "response_headers_policy_id" {
  description = "Optional CloudFront response headers policy owned by the caller."
  type        = string
  default     = null
}

variable "http_version" {
  description = "HTTP versions offered to viewers; match other distributions sharing the certificate."
  type        = string
  default     = "http2and3"
}

variable "viewer_request_function_code" {
  description = "Optional cloudfront-js-2.0 viewer-request function source for the default behavior."
  type        = string
  default     = null
}

variable "viewer_request_function_kvs_arn" {
  description = "Optional CloudFront key-value store the viewer-request function reads."
  type        = string
  default     = null
}

variable "not_found_page" {
  description = "Optional bucket path served with HTTP 404 when a key is missing or denied."
  type        = string
  default     = null
}

variable "name" {
  description = "Bucket name. WAF logging destinations MUST start with aws-waf-logs- (hard AWS constraint)."
  type        = string
}

variable "transition_ia_days" {
  description = "Days before objects transition to STANDARD_IA."
  type        = number
  default     = 30
}

variable "expire_days" {
  description = "Days before objects are deleted."
  type        = number
  default     = 400
}

variable "policy_json" {
  description = "Bucket policy granting the AWS log-delivery principal write access. Null = no policy."
  type        = string
  default     = null
}

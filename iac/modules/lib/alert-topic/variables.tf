variable "name" {
  description = "Name of the encrypted SNS topic and its KMS alias."
  type        = string
}

variable "display_name" {
  description = "Display name for the SNS topic."
  type        = string
}

variable "allow_rds_events" {
  description = "Allow RDS event subscriptions in this account to publish to the topic."
  type        = bool
  default     = false
}

variable "tags" {
  description = "Tags applied to the SNS topic and KMS key."
  type        = map(string)
  default     = {}
}

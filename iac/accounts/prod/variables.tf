variable "aws_region" {
  description = "Primary region for the provider session. Route 53/IAM are global or region-fixed per resource; only the DNSSEC KMS key is region-pinned (us-east-1, via the aliased provider)."
  type        = string
  default     = "eu-west-2"
}

variable "domain_name" {
  description = "Apex domain for the public hosted zone."
  type        = string
  default     = "zk.money"
}

variable "github_repo" {
  description = "GitHub repo (owner/name) allowed to assume the core-infra OIDC roles."
  type        = string
  default     = "aztec-labs-eng/obsidion-wallet"
}

variable "oidc_provider_arn" {
  description = "Optional ARN override for the GitHub OIDC provider. Default (null) looks it up via data source — it already exists in this account (envs/prod's admin role uses the same one)."
  type        = string
  default     = null
}

variable "mailgun_dkim_record" {
  description = "Complete unquoted TXT value for krs._domainkey.mailgun.zk.money, copied from Mailgun."
  type        = string
  nullable    = false

  validation {
    condition     = can(regex("^k=rsa; p=[A-Za-z0-9+/]{128,}={0,2};?$", var.mailgun_dkim_record))
    error_message = "Copy the complete Mailgun DKIM value (k=rsa; p= followed by the public key), without quotes or line breaks."
  }
}

variable "mailgun_dmarc_record" {
  description = "Complete unquoted TXT value for _dmarc.mailgun.zk.money, including Mailgun's full reporting address."
  type        = string
  nullable    = false

  validation {
    condition     = can(regex("^v=DMARC1;[^\r\n]*[; ]rua=mailto:[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+[.][A-Za-z]{2,}(;[^\r\n]*)?$", var.mailgun_dmarc_record))
    error_message = "Copy the complete Mailgun DMARC value, including the full rua=mailto: reporting address, without quotes or line breaks."
  }
}

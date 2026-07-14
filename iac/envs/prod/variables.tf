variable "aws_region" {
  description = "Primary region for the prod account. KMS keys are regional; the EOA-address script defaults to this region too."
  type        = string
  default     = "eu-west-2"

  validation {
    condition     = var.aws_region == "eu-west-2"
    error_message = "Prod is locked to eu-west-2 (London). Change here, in backend.tf, and re-derive the EOA if you move regions."
  }
}

variable "aws_profile" {
  description = "AWS profile for the prod account. Null uses the ambient credential chain (env / SSO / IMDS)."
  type        = string
  default     = null
}

variable "service_domain_zone" {
  description = "Hosted-zone apex where prod service DNS records live (zk.money). The zone lives in the prod account (managed by iac/dns — prod is the apex, not a delegated subzone); Terraform discovers its zone ID via data source."
  type        = string
  default     = "zk.money"
}

variable "publish_dns" {
  description = "Create the public <service>.zk.money A-alias records (addresses + account for the initial launch; fees + email-registry are deferred — their records are commented out with the services). Default false so the tier can be applied pre-launch WITHOUT publicly-discoverable endpoints — services stand up on their *.cloudfront.net domains only; flip to true at launch to publish. Note: the *.zk.money ACM cert is issued regardless (visible in CT logs) — gate that separately if CT-log stealth also matters."
  type        = bool
  default     = false
}

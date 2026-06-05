variable "aws_region" {
  description = "Primary region for the provider session. Route 53 itself is global; only the DNSSEC KMS key is region-pinned (us-east-1, via the aliased provider)."
  type        = string
  default     = "eu-west-2"
}

variable "domain_name" {
  description = "Apex domain for the public hosted zone."
  type        = string
  default     = "zk.money"
}

variable "staging_subzone_ds_record" {
  description = "DS record for the staging.zk.money subzone KSK. Read from the ens_anchor_zone_ds_record output of iac/envs/staging after applying DNSSEC signing there. Format: \"<key-tag> <algorithm> <digest-type> <digest>\". Empty (default) = resource not created. Publish only after the staging zone is signing AND the NS delegation is serving its live nameservers."
  type        = string
  default     = ""
}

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

variable "staging_ens_anchor_owner" {
  description = "Ethereum address for the `_ens.staging.zk.money` TXT record (`a=<address>`). The ENS DNSRegistrar (Sepolia) assigns ownership of `staging.zk.money` in ENS to this address, and deploy-ens-staging must send the claim tx FROM it — so it must be the staging deployer EOA. Derive without exposing the key: cast wallet address \"$(aws ssm get-parameter --name /obsidion/staging/deploy/DEPLOYER_PRIVATE_KEY --with-decryption --query Parameter.Value --output text)\". Empty (default) skips the TXT record so plans stay green pre-derivation."
  type        = string
  default     = ""

  validation {
    condition     = var.staging_ens_anchor_owner == "" || can(regex("^0x[0-9a-fA-F]{40}$", var.staging_ens_anchor_owner))
    error_message = "Must be a 0x-prefixed 20-byte hex Ethereum address, or empty to skip the TXT record."
  }
}

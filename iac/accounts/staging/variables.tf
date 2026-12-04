variable "aws_region" {
  type    = string
  default = "eu-west-2"

  validation {
    condition     = var.aws_region == "eu-west-2"
    error_message = "Staging is locked to eu-west-2 (London). The aliased aws.us_east_1 provider stays for the DNSSEC KMS key only. Update providers.tf/backend.tf here and iac/zkmoney-app if changing primary region."
  }
}

variable "github_repo" {
  description = "owner/name."
  type        = string
  default     = "aztec-labs-eng/zkmoney"
}

variable "github_sub_claim_prefix" {
  description = "GitHub OIDC subject prefix after the repository rename; verify against the repository OIDC customization API before applying."
  type        = string
  default     = "repo:aztec-labs-eng@278675722/zkmoney@880588873"
  nullable    = false
}

variable "oidc_provider_arn" {
  description = <<-EOT
    Optional ARN override for the GitHub OIDC provider. Default (null)
    looks the provider up via data source — the right behavior when
    another tier (dev) in the same account already owns the provider.

    The OIDC provider for token.actions.githubusercontent.com is a
    singleton per AWS account. If you're standing up staging in a
    greenfield single-tier account where no provider exists yet, create
    one out-of-band first:

      aws iam create-open-id-connect-provider \\
        --url https://token.actions.githubusercontent.com \\
        --client-id-list sts.amazonaws.com \\
        --thumbprint-list 6938fd4d98bab03faadb97b34396831e3780aea1

    Or set this var to a literal ARN to short-circuit the data lookup.
  EOT
  type        = string
  default     = null
}

# ─── DNS + address-registry ARN scoping ──────────────────────────────────────

variable "service_domain_zone" {
  description = "Hosted-zone apex this root owns and signs (e.g. `staging.zk.money`). The parent zk.money zone (iac/accounts/prod) carries its NS delegation and DS record."
  type        = string
  default     = "staging.zk.money"
}

variable "ens_anchor_owner_address" {
  description = "Ethereum address for the `_ens.<service_domain_zone>` TXT record (`a=<address>`). The ENS DNSRegistrar assigns ENS ownership of the claimed name to this address, and deploy-ens-staging must send the claim tx FROM it — so it must be the staging deployer EOA. Derive: cast wallet address \"$(aws ssm get-parameter --name /obsidion/staging/deploy/DEPLOYER_PRIVATE_KEY --with-decryption --query Parameter.Value --output text)\". Empty skips the record so plans stay green pre-derivation; the default below is the address already claimed for staging.zk.money."
  type        = string
  default     = "0x14b03bd5380c68658bc66962c793eb3aee9fc59b"

  validation {
    condition     = var.ens_anchor_owner_address == "" || can(regex("^0x[0-9a-fA-F]{40}$", var.ens_anchor_owner_address))
    error_message = "Must be a 0x-prefixed 20-byte hex Ethereum address, or empty to skip the TXT record."
  }
}

variable "address_registry_bucket_name" {
  description = "Globally-unique S3 bucket name for the contract address registry (the bucket lives in the staging tier, iac/zkmoney-app; this root only needs the name to build a deterministic ARN for the plan role's policy)."
  type        = string
  default     = "obsidion-address-registry-staging"
}

variable "preview_domain_zone" {
  description = "Hosted-zone apex for prod-backed wallet previews (e.g. `preview.zk.money`), owned by this account. The parent zk.money zone (iac/accounts/prod) carries its NS delegation; the staging tier (iac/zkmoney-app) writes the preview wildcard and its certificate validation into it."
  type        = string
  default     = "preview.zk.money"
}

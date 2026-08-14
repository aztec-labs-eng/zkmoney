variable "aws_region" {
  type    = string
  default = "eu-west-2"

  validation {
    condition     = var.aws_region == "eu-west-2"
    error_message = "Staging is locked to eu-west-2 (London). The aliased aws.us_east_1 provider stays for the DNSSEC KMS key only. Update providers.tf/backend.tf here and iac/deployment if changing primary region."
  }
}

variable "github_repo" {
  description = "owner/name."
  type        = string
  default     = "aztec-labs-eng/obsidion-wallet"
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
  description = "Hosted-zone apex this root signs (e.g. `staging.zk.money`). The zone is provisioned out-of-band via NS delegation from the parent account; Terraform discovers its zone ID via data source."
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
  description = "Globally-unique S3 bucket name for the contract address registry (the address registry lives in the staging tier, iac/deployment; this root only needs the name to build a deterministic ARN for the deploy + infra-apply OIDC roles' policies)."
  type        = string
  default     = "obsidion-address-registry-staging"
}

# ─── Desktop download CDN (staging) ─────────────────────────────────────────

variable "desktop_downloads_bucket_name" {
  description = "Globally-unique S3 bucket name for the staging desktop download CDN (the bucket itself lives in iac/desktop-deployment, applied as staging; this root only needs the name to build deterministic ARNs for the publish and infra-apply roles' policies). Must match what that root resolves desktop_downloads_bucket_name to."
  type        = string
  default     = "obsidion-staging-desktop-downloads"
}

variable "desktop_downloads_distribution_id" {
  description = "CloudFront distribution id behind dl.staging.zk.money, narrowing the publish role's cloudfront:CreateInvalidation grant to that one distribution. null — the pre-bring-up state, since the id is AWS-assigned — leaves it wildcarded across this account's distributions; set it from iac/desktop-deployment's desktop_downloads_distribution_id output after the first staging apply."
  type        = string
  default     = null
  nullable    = true
}

variable "desktop_publish_allow_latest_delete" {
  description = "Add s3:DeleteObject on desktop/latest/* to the publish role. Needed only if the publish workflow mirrors with `aws s3 sync --delete`; without it, a file that disappears between pre-releases lingers in the mirror. Default false keeps the role write-only. The versioned prefix is never deletable either way."
  type        = bool
  default     = false
}

variable "config_service_enabled" {
  description = "Attach the deploy role's config-service publish policy. Off until ../app's config_service_enabled flips — keep the two in lockstep."
  type        = bool
  default     = false
}

variable "config_service_bucket_name" {
  description = "Globally-unique S3 bucket name for the config service (the config service lives in the staging tier, iac/deployment; this root only needs the name for the deploy role's publish policy). null derives <name_prefix>-config-service."
  type        = string
  default     = null
  nullable    = true
}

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

# ─── cloud-console deployment authority ──────────────────────────────────────

variable "cloud_console" {
  description = <<-EOT
    Deployment authority for aztec-labs-eng/cloud-console (cloud-console.tf). Null, the default, creates
    nothing. Every value comes from the account's verified inventory, the applied reader roles or the
    account owner's console bootstrap (README.md). dns_mode may be omitted (it defaults to "managed"),
    route53_zone_id and host are omitted with dns_mode "external", and distribution_id and
    scalable_target_arn stay unset until the bootstrap.

      vpc_id              — VPC the console security groups are created in.
      dns_mode            — owner of the console host's DNS records, matching dns_mode in infra/console.
                            "managed" (the default): infra/console writes them in route53_zone_id, a zone in
                            this account. "external": another account's Terraform root writes them, such as
                            the production zk.money root; the console roles get no Route 53 access, and
                            route53_zone_id and host are omitted.
      route53_zone_id     — "managed" only: hosted zone in this account that holds the console host record.
      host                — "managed" only: console host name, lowercase, no trailing dot. The deploy role may
                            change only the A/AAAA records of this exact name.
      reader_role_arns    — exact database reader roles (obsidion-<tier>-cloud-console-reader) the console
                            task may assume, staging and prod. Empty until those roles exist.
      distribution_id     — the console's CloudFront distribution. While null, the console roles can reach no
                            distribution.
      scalable_target_arn — the console service's scalable target. While null, the console roles can reach no
                            scalable target.
  EOT
  type = object({
    vpc_id              = string
    dns_mode            = optional(string, "managed")
    route53_zone_id     = optional(string)
    host                = optional(string)
    reader_role_arns    = list(string)
    distribution_id     = optional(string)
    scalable_target_arn = optional(string)
  })
  default = null

  validation {
    condition     = var.cloud_console == null || can(regex("^vpc-([0-9a-f]{8}|[0-9a-f]{17})$", var.cloud_console.vpc_id))
    error_message = "cloud_console.vpc_id must be a VPC id (vpc- followed by 8 or 17 hex digits)."
  }

  validation {
    condition     = var.cloud_console == null || try(contains(["managed", "external"], var.cloud_console.dns_mode), false)
    error_message = "cloud_console.dns_mode must be \"managed\" or \"external\"."
  }

  validation {
    condition     = var.cloud_console == null || try(var.cloud_console.dns_mode != "managed", false) || can(regex("^Z[0-9A-Z]{1,31}$", var.cloud_console.route53_zone_id))
    error_message = "With cloud_console.dns_mode \"managed\", route53_zone_id must be a Route 53 hosted zone id (Z followed by uppercase letters and digits)."
  }

  validation {
    condition     = var.cloud_console == null || try(var.cloud_console.dns_mode != "managed", false) || can(regex("^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z]{2,63}$", var.cloud_console.host))
    error_message = "With cloud_console.dns_mode \"managed\", host must be a lowercase DNS name without a trailing dot, as Route 53 normalizes it."
  }

  # External records belong to the zone's own root. A zone or host here would be unused, so it is
  # rejected rather than ignored.
  validation {
    condition     = var.cloud_console == null || try(var.cloud_console.dns_mode != "external", false) || try(var.cloud_console.route53_zone_id == null && var.cloud_console.host == null, false)
    error_message = "With cloud_console.dns_mode \"external\", omit route53_zone_id and host: the zone's own Terraform root writes the console's DNS records."
  }

  validation {
    condition = var.cloud_console == null || try(alltrue([
      for arn in var.cloud_console.reader_role_arns :
      can(regex("^arn:aws:iam::[0-9]{12}:role/obsidion-(staging|prod)-cloud-console-reader$", arn))
    ]), false)
    error_message = "cloud_console.reader_role_arns entries must be exact arn:aws:iam::<account>:role/obsidion-<staging|prod>-cloud-console-reader ARNs."
  }

  # Both become IAM resource ARNs, where * and ? are wildcards.
  validation {
    condition     = var.cloud_console == null || try(var.cloud_console.distribution_id == null, true) || can(regex("^[0-9A-Z]+$", var.cloud_console.distribution_id))
    error_message = "cloud_console.distribution_id must be a CloudFront distribution id (uppercase letters and digits)."
  }

  validation {
    condition     = var.cloud_console == null || try(var.cloud_console.scalable_target_arn == null, true) || can(regex("^arn:aws:application-autoscaling:[a-z0-9-]+:[0-9]{12}:scalable-target/[0-9A-Za-z-]+$", var.cloud_console.scalable_target_arn))
    error_message = "cloud_console.scalable_target_arn must be an exact arn:aws:application-autoscaling:<region>:<account>:scalable-target/<id> ARN."
  }
}

variable "aws_region" {
  type    = string
  default = "eu-west-2"

  validation {
    condition     = var.aws_region == "eu-west-2"
    error_message = "Staging is locked to eu-west-2 (London). The aliased aws.us_east_1 provider stays for CloudFront ACM certs + CloudFront-scoped WAF only. Update providers.tf, backend.tf, the azs default (variables.tf), and any CloudFront/ACM cert wiring in main.tf if changing primary region."
  }
}

variable "github_repo" {
  description = "owner/name."
  type        = string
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

# ─── Address registry ───────────────────────────────────────────────────────

variable "address_registry_bucket_name" {
  description = "Globally-unique S3 bucket name for the contract address registry."
  type        = string
}

# Address-registry alias and cert are no longer inputs: the alias is
# hardcoded to `addresses.<service_domain_zone>` (mirrors dev) and the
# cert is the us-east-1 wildcard provisioned in main.tf.

# ─── core-backend ────────────────────────────────────────────────────────────

variable "azs" {
  description = "Two AZs to spread VPC subnets across."
  type        = list(string)
  default     = ["eu-west-2a", "eu-west-2b"]
}

# alb_certificate_arn is no longer an input — main.tf provisions the cert
# in eu-west-2 via aws_acm_certificate.alb + DNS validation against
# service_domain_zone.

variable "service_domain_suffix" {
  description = "Hostname suffix for ALB-routed services. Each service gets <name>.<suffix>, e.g. fees.staging.zk.money."
  type        = string
}

variable "service_domain_zone" {
  description = "Hosted-zone apex where service DNS records live (e.g. `staging.zk.money`). The zone is provisioned out-of-band via NS delegation from the parent account; Terraform discovers its zone ID via data source. Usually equal to service_domain_suffix; can differ if records sit in a parent zone with no subdomain delegation."
  type        = string
}

variable "ens_anchor_owner_address" {
  description = "Ethereum address for the `_ens.<service_domain_zone>` TXT record (`a=<address>`). The ENS DNSRegistrar assigns ENS ownership of the claimed name to this address, and deploy-ens-staging must send the claim tx FROM it — so it must be the staging deployer EOA. Derive: cast wallet address \"$(aws ssm get-parameter --name /obsidion/staging/deploy/DEPLOYER_PRIVATE_KEY --with-decryption --query Parameter.Value --output text)\". Empty (default) skips the record so plans stay green pre-derivation."
  type        = string
  default     = ""

  validation {
    condition     = var.ens_anchor_owner_address == "" || can(regex("^0x[0-9a-fA-F]{40}$", var.ens_anchor_owner_address))
    error_message = "Must be a 0x-prefixed 20-byte hex Ethereum address, or empty to skip the TXT record."
  }
}

# cloudfront_certificate_arn_us_east_1 is no longer an input — main.tf
# provisions the cert in us-east-1 via aws_acm_certificate.edge + DNS
# validation against service_domain_zone (same SAN as the ALB cert).

# ─── Service image tags ──────────────────────────────────────────────────────

variable "fees_image_tag" {
  description = "Container tag for the fees service. CI sets this to the commit SHA."
  type        = string
  default     = "latest"
}

variable "email_registry_image_tag" {
  description = "Container tag for the email-registry image. Shared by the HTTP service and the JWK cron worker; both are different CMDs on the same image."
  type        = string
  default     = "latest"
}

variable "account_service_image_tag" {
  description = "Container tag for account-service. CI sets this to the commit SHA; used on first bring-up while account_service_track_deployed_image is false."
  type        = string
  default     = "latest"
}

variable "account_service_track_deployed_image" {
  description = "Reuse the live task-def image (true) or pin account_service_image_tag (false). Existing services hardcode true, but a brand-new task-def family fails the track data source on its first apply — so bring up with false, then flip the tfvar to true so CI roll jobs own the image. See iac/docs/staging-deploy-runbook.md."
  type        = bool
  default     = false
}

variable "account_service_enabled_services" {
  description = "account-service ENABLED_SERVICES value. Full a1 gasless path is \"domain,paymaster,bundler\"; set \"domain\" for a phased first deploy that proves App-Attest with zero funds at risk, then flip back."
  type        = string
  default     = "domain,paymaster,bundler"
}

variable "account_service_per_op_max_cost_wei" {
  description = "Staging-realistic per-op max cost (wei) anchoring the funding-monitor warn/page/critical thresholds. The code default (0.43 ETH) is mainnet-scale and would alarm permanently on a Sepolia-sized deposit; the \"0\" default keeps the monitor inert. Set this to the real per-op cost for the monitor to be meaningful."
  type        = string
  default     = "0"
}

variable "account_service_paymaster_owner_multisig_address" {
  description = "Optional external multisig/hardware address for the R11 gated OxidePaymaster owner. Empty (default) provisions a separate-approval KMS key (module.account_service_paymaster_owner_key) as the owner-transfer target; set a 0x address to transfer ownership to a multisig instead, in which case the KMS owner key is not created. Either way the target's signing authority stays off the routine CI/laptop path."
  type        = string
  default     = ""

  validation {
    condition     = var.account_service_paymaster_owner_multisig_address == "" || can(regex("^0x[0-9a-fA-F]{40}$", var.account_service_paymaster_owner_multisig_address))
    error_message = "Must be a 0x-prefixed 20-byte hex Ethereum address, or empty to use the KMS owner key."
  }
}

# ─── Lambda packaging ────────────────────────────────────────────────────────

variable "paylink_get_lambda_zip_path" {
  description = "Path to the pre-built paylink-get Lambda zip. Stub-zip-friendly for first bring-up."
  type        = string
}

variable "paylink_store_lambda_zip_path" {
  description = "Path to the pre-built paylink-store Lambda zip. Stub-zip-friendly for first bring-up."
  type        = string
}

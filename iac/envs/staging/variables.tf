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

# ─── Address registry ───────────────────────────────────────────────────────

variable "address_registry_bucket_name" {
  description = "Globally-unique S3 bucket name for the contract address registry."
  type        = string
  default     = "obsidion-address-registry-staging"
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
  description = "Hostname suffix for ALB-routed services. Each service gets <name>.<suffix>, e.g. email-registry.staging.zk.money."
  type        = string
  default     = "staging.zk.money"
}

variable "service_domain_zone" {
  description = "Hosted-zone apex where service DNS records live (e.g. `staging.zk.money`). The zone is provisioned out-of-band via NS delegation from the parent account; Terraform discovers its zone ID via data source. Usually equal to service_domain_suffix; can differ if records sit in a parent zone with no subdomain delegation."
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

# cloudfront_certificate_arn_us_east_1 is no longer an input — main.tf
# provisions the cert in us-east-1 via aws_acm_certificate.edge + DNS
# validation against service_domain_zone (same SAN as the ALB cert).

# ─── Service image tags ──────────────────────────────────────────────────────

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
  description = "Reuse the live task-def image (true) or pin account_service_image_tag (false). true is the steady state — CI roll jobs own the image. Only set false temporarily when bringing up a brand-new task-def family from scratch, since the track data source fails on its first apply before any revision exists. See iac/docs/staging-deploy-runbook.md."
  type        = bool
  default     = true
}

variable "account_service_enabled_services" {
  description = "account-service ENABLED_SERVICES value. Full a1 gasless path is \"domain,paymaster,bundler\"; set \"domain\" for a phased first deploy that proves App-Attest with zero funds at risk, then flip back. Adding \"xauth\" enables browser (web-wallet) onboarding: it also flips OXIDE_ACCOUNT_ACCEPTED_CREDENTIALS to \"app-attest,x-session\" and declares the OXIDE_ACCOUNT_X_CLIENT_{ID,SECRET} secret shells, which must be seeded in the same window or validate-staging-secrets.sh blocks every deploy. The redirect URI is not a secret — see account_service_x_redirect_uri. xauth is on by default here because it's already live on staging (the two X-OAuth secret shells are seeded, not \"REPLACE\")."
  type        = string
  default     = "domain,paymaster,bundler,xauth"
}

variable "account_service_x_redirect_uri" {
  description = "Where X returns the user after consent: the wallet origin's /auth/x/callback. Registered byte-for-byte on the X app or the code exchange is refused. The service sends its own configured value, so this one URL decides which origin can complete sign-in — swapping it to http://localhost:5173/auth/x/callback for local testing takes the deployed wallet out of service. Public by nature (it rides in the authorize URL and GET /xauth/info serves it unauthenticated), so it is a tfvar rather than an SSM secret."
  type        = string
  default     = "https://zkmoney-web-wallet.vercel.app/auth/x/callback"
}

# ─── Lambda packaging ────────────────────────────────────────────────────────

variable "paylink_get_lambda_zip_path" {
  description = "Path to the pre-built paylink-get Lambda zip. Stub-zip-friendly for first bring-up — the module ignore_changes on filename/source_code_hash, so CI's update-function-code owns the real code post-bring-up and this value is never revisited."
  type        = string
  default     = "../../scripts/lambda-stub.zip"
}

variable "paylink_store_lambda_zip_path" {
  description = "Path to the pre-built paylink-store Lambda zip. Stub-zip-friendly for first bring-up — the module ignore_changes on filename/source_code_hash, so CI's update-function-code owns the real code post-bring-up and this value is never revisited."
  type        = string
  default     = "../../scripts/lambda-stub.zip"
}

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

variable "ens_gateway_image_tag" {
  description = "Container tag for ens-gateway. CI sets this to the commit SHA."
  type        = string
  default     = "latest"
}

variable "bridge_relayer_image_tag" {
  description = "Container tag for bridge-relayer. CI sets this to the commit SHA."
  type        = string
  default     = "latest"
}

variable "email_registry_image_tag" {
  description = "Container tag for the email-registry image. Shared by the HTTP service and the JWK cron worker; both are different CMDs on the same image."
  type        = string
  default     = "latest"
}

# ─── Lambda packaging ────────────────────────────────────────────────────────

variable "mailgun_lambda_zip_path" {
  description = "Local filesystem path to the pre-built mailgun-deliver Lambda zip. CI produces this and writes it to a known location before terraform apply. For initial bring-up, point at iac/scripts/lambda-stub.zip (a no-op handler) so terraform apply succeeds before the real Lambda is built."
  type        = string
}

variable "paylink_get_lambda_zip_path" {
  description = "Path to the pre-built paylink-get Lambda zip. Stub-zip-friendly for first bring-up."
  type        = string
}

variable "paylink_store_lambda_zip_path" {
  description = "Path to the pre-built paylink-store Lambda zip. Stub-zip-friendly for first bring-up."
  type        = string
}

variable "jwk_probe_lambda_zip_path" {
  description = "Path to the pre-built OIDC oracle probe (jwk-probe) Lambda zip, bundled by iac/scripts/build-lambdas.sh. Stub-zip-friendly for first bring-up; deploy-lambdas-staging.yml rolls real code via update-function-code."
  type        = string
}

# ─── OIDC oracle alerting (Unit 7) ───────────────────────────────────────────

variable "jwk_alert_endpoint" {
  description = <<-EOT
    SNS subscription target for the OIDC oracle alarms (a dead probe, a
    never-converging committer, a commit failure, a stale operator key).

    PRECONDITION: this MUST be set to a real notification target before the
    alarms notify anyone — an empty value subscribes nothing and the alarms
    page into the void. Pick ONE the team owns:
      - protocol "email":  an inbox, e.g. "oncall@obsidion.xyz" (AWS sends a
        confirmation link the recipient must click before delivery starts).
      - protocol "https":  a Slack/PagerDuty incoming-webhook URL.
    The protocol is inferred from the value (https:// ⇒ "https", else "email").
    Leave empty ("") to provision the topic + alarms without a subscriber —
    useful for a first `terraform apply` before the target is decided.
  EOT
  type        = string
  default     = ""
}

variable "jwk_operator_key_max_age_days" {
  description = "Operator-key-age alarm threshold (days). The commit task emits operator.key_age_days from the ADMIN_SECRET_KEY SSM parameter's LastModifiedDate; the alarm fires when it exceeds this. Default 90."
  type        = number
  default     = 90
}

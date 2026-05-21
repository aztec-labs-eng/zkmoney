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
  description = "ARN of the existing GitHub OIDC provider. Null = create a new one (only one provider per account)."
  type        = string
  default     = null
}

# ─── Address registry ───────────────────────────────────────────────────────

variable "address_registry_bucket_name" {
  description = "Globally-unique S3 bucket name for the contract address registry."
  type        = string
}

variable "address_registry_aliases" {
  description = "CNAMEs for the CloudFront distribution. Empty to use the default *.cloudfront.net domain."
  type        = list(string)
  default     = []
}

variable "address_registry_acm_certificate_arn" {
  description = "ACM cert ARN in us-east-1, required when address_registry_aliases is non-empty."
  type        = string
  default     = null
}

# ─── core-backend ────────────────────────────────────────────────────────────

variable "azs" {
  description = "Two AZs to spread VPC subnets across."
  type        = list(string)
  default     = ["eu-west-2a", "eu-west-2b"]
}

variable "alb_certificate_arn" {
  description = "ACM cert ARN in var.aws_region for *.staging.obsidion.xyz (or whatever domain fronts the ALB)."
  type        = string
}

variable "service_domain_suffix" {
  description = "Hostname suffix for ALB-routed services. Each service gets <name>.<suffix>, e.g. fees.staging.obsidion.xyz."
  type        = string
}

variable "service_domain_zone" {
  description = "Hosted-zone apex where service DNS records live (e.g. `staging.obsidion.xyz`). The zone is provisioned out-of-band via NS delegation from the parent account; Terraform discovers its zone ID via data source. Usually equal to service_domain_suffix; can differ if records sit in a parent zone with no subdomain delegation."
  type        = string
}

# ─── CloudFront in front of services ─────────────────────────────────────────

variable "cloudfront_certificate_arn_us_east_1" {
  description = "ACM cert ARN in us-east-1 covering the public CloudFront aliases (e.g. ens-gateway.staging.obsidion.xyz). Required because CloudFront only consumes us-east-1 certs."
  type        = string
}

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

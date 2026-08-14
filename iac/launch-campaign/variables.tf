variable "environment" {
  description = "Which campaign environment this run shapes: dev, staging, or prod. No default: every invocation says which. Each lives in its own AWS account."
  type        = string

  validation {
    condition     = contains(["dev", "staging", "prod"], var.environment)
    error_message = "environment must be \"dev\", \"staging\" or \"prod\"."
  }
}

variable "aws_region" {
  description = "Region for the OG image bucket. The app derives the public object URL from bucket + region, so changing it after launch invalidates already-shared preview URLs."
  type        = string
  default     = "eu-west-2"
}

variable "aws_profile" {
  description = "AWS profile. Null uses the ambient credential chain (env / SSO / IMDS); CI never sets it."
  type        = string
  default     = null
}

variable "bucket_name" {
  description = "Override the derived bucket name (S3 names are global, so the default may be taken)."
  type        = string
  default     = null
}

variable "api_domain" {
  description = "Custom domain for the campaign API; the Vercel rewrite targets it. Null uses the per-env default (dev/staging: api.launch.<env>.zk.money; none for prod, which skips the API Gateway domain resources). An empty string skips them even where a default exists."
  type        = string
  default     = null
}

variable "api_certificate_arn" {
  description = "ACM certificate (same region) covering api_domain, requested and DNS-validated out-of-band. Null looks up the account's issued certificate for api_domain (iac/dns provisions it for dev/staging)."
  type        = string
  default     = null
}

variable "cdn_domain" {
  description = "Custom domain for the OG-image CDN (CloudFront in front of the bucket). Null uses the per-env default (dev/staging: cdn.launch.<env>.zk.money; none for prod, which skips the CDN). An empty string skips it even where a default exists."
  type        = string
  default     = null
}

variable "cdn_certificate_arn" {
  description = "ACM certificate in us-east-1 covering cdn_domain (CloudFront accepts no other region). Null looks up the account's issued certificate (iac/dns provisions it for dev/staging)."
  type        = string
  default     = null
}

variable "dns_zone_id" {
  description = "Route 53 zone holding the api_domain/cdn_domain alias records. Null looks up the Terraform-managed zone where one exists (dev/staging: <env>.zk.money via iac/dns); environments without one keep DNS out-of-band (point a CNAME at the api_custom_domain_target output)."
  type        = string
  default     = null
}

variable "rds_instance_class" {
  description = "Instance class for the staging/prod campaign database (rds.tf; dev has no RDS). One value for both so staging mirrors prod."
  type        = string
  default     = "db.t4g.micro"
}

variable "github_repo" {
  description = "GitHub org/repo whose Actions runs may assume the CI deploy role (oidc.tf)."
  type        = string
  default     = "aztec-labs-eng/obsidion-wallet"
}

variable "expected_account_ids" {
  description = "Per-environment account interlock; a null entry skips the check. Defaults are the Obsidion account ids for each environment."
  type        = map(string)
  default = {
    dev     = "537528034684"
    staging = "482881544723"
    prod    = "478111025638"
  }
}

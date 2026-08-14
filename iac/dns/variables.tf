variable "environment" {
  description = "Which environment's zone this run shapes. Only dev for now: staging and prod DNS pre-date Terraform and stay unmanaged in their accounts."
  type        = string

  validation {
    condition     = var.environment == "dev"
    error_message = "environment must be \"dev\"; staging/prod zones are managed out-of-band."
  }
}

variable "aws_region" {
  description = "Region for the ACM certificate; must match the launch-campaign API's region (regional API Gateway domains need a same-region certificate). Route 53 itself is global."
  type        = string
  default     = "eu-west-2"
}

variable "aws_profile" {
  description = "AWS profile. Null uses the ambient credential chain (env / SSO / IMDS); CI never sets it."
  type        = string
  default     = null
}

variable "launch_api_domain" {
  description = "Hostname the launch-campaign API certificate covers, inside this zone. Null skips the certificate."
  type        = string
  default     = "api.launch.dev.zk.money"
}

variable "launch_cdn_domain" {
  description = "Hostname of the OG-image CDN (CloudFront), inside this zone; its certificate is provisioned in us-east-1 as CloudFront requires. Null skips the certificate."
  type        = string
  default     = "cdn.launch.dev.zk.money"
}

variable "launch_web_domain" {
  description = "Hostname of the Vercel-hosted launch-campaign front end, inside this zone. Null skips the record."
  type        = string
  default     = "launch.dev.zk.money"
}

variable "launch_web_vercel_target" {
  description = "CNAME target Vercel assigns for the front-end domain (the dashboard shows it when adding the domain to the project)."
  type        = string
  default     = "cname.vercel-dns.com"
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

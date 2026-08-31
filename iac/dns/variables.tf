variable "environment" {
  description = "Which environment's zone this run shapes. Dev's zone was created here; staging's pre-dates Terraform and is adopted via terraform import (see README). Prod (apex zk.money) stays out until its campaign domains are decided."
  type        = string

  validation {
    condition     = contains(["dev", "staging"], var.environment)
    error_message = "environment must be \"dev\" or \"staging\"; the prod zone is managed out-of-band."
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
  description = "Hostname the launch-campaign API certificate covers, inside this zone. Null uses the per-env default (api.launch.<env>.zk.money); an empty string skips the certificate."
  type        = string
  default     = null
}

variable "launch_cdn_domain" {
  description = "Hostname of the OG-image CDN (CloudFront); its certificate is provisioned in us-east-1 as CloudFront requires. Null uses the per-env default (cdn.launch.<env>.zk.money); an empty string skips the certificate."
  type        = string
  default     = null
}

variable "launch_web_domain" {
  description = "Hostname of the Vercel-hosted launch-campaign front end. Null uses the per-env default (launch.<env>.zk.money); an empty string skips the record."
  type        = string
  default     = null
}

variable "launch_web_vercel_target" {
  description = "CNAME target Vercel assigns for the front-end domain (the dashboard shows it when adding the domain to the project)."
  type        = string
  default     = "cname.vercel-dns.com"
}

variable "download_web_domain" {
  description = "Hostname of the Vercel-hosted desktop download page. Null uses the per-env default (download.staging.zk.money; dev has none, so the record is skipped there); an empty string skips the record."
  type        = string
  default     = null
}

variable "download_web_vercel_target" {
  description = "CNAME target Vercel assigns for the download domain (the desktop-download-web project's Domains tab shows it)."
  type        = string
  default     = "1390e39e9fac466c.vercel-dns-016.com"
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

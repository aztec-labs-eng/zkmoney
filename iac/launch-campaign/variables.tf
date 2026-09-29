variable "environment" {
  description = "Which campaign environment this run shapes: dev, staging, or prod. No default: every invocation says which. Each lives in its own AWS account."
  type        = string

  validation {
    condition     = contains(["dev", "staging", "prod"], var.environment)
    error_message = "environment must be \"dev\", \"staging\" or \"prod\"."
  }
}

variable "aws_region" {
  description = "Region for every regional resource in this root (API, queue, database, OG bucket). Null uses the per-environment default (main.tf): us-east-1 for staging and prod, whose database holds user emails and IPs that must reside in the US; eu-west-2 for dev, whose data lives in Neon. The app derives the public OG object URL from bucket + region, so changing it after launch invalidates already-shared card URLs wherever the CDN is off."
  type        = string
  default     = null

  validation {
    condition     = var.aws_region == null ? true : var.environment == "dev" || startswith(var.aws_region, "us-")
    error_message = "aws_region must be a US region for staging and prod: their campaign database holds user emails and IPs, which must reside in the US."
  }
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
  description = "Custom domain for the campaign API; the Vercel rewrite targets it. Must sit inside the environment's zone (dns.tf), where its certificate and alias record are created. Null uses the per-env default: api.launch.<env>.zk.money for dev and staging, api.launch.zk.money for prod. An empty string skips them even where a default exists."
  type        = string
  default     = null
}

variable "cdn_domain" {
  description = "Custom domain for the OG-image CDN (CloudFront in front of the bucket). Must sit inside the environment's zone (dns.tf), where its us-east-1 certificate and alias records are created. Null uses the per-env default: cdn.launch.<env>.zk.money for dev and staging, cdn.launch.zk.money for prod. An empty string skips it even where a default exists."
  type        = string
  default     = null
}

variable "web_domain" {
  description = "Hostname of the Vercel-hosted front end, CNAMEd to web_vercel_target inside the environment's zone. Null uses the per-env default (dev/staging: launch.<env>.zk.money; none for prod); an empty string skips the record."
  type        = string
  default     = null
}

variable "web_vercel_target" {
  description = "CNAME target Vercel assigns for the front-end domain (the dashboard shows it when adding the domain to the project)."
  type        = string
  default     = "cname.vercel-dns.com"
}

variable "site_domain" {
  description = "Hostname of the AWS front end (frontend.tf), aliased to its CloudFront distribution inside the environment's zone, where its us-east-1 certificate is created. Null uses the per-env default: dev launch-aws.dev.zk.money, staging launch.staging.zk.money, prod launch.zk.money. An empty string skips custom DNS even where a default exists."
  type        = string
  default     = null
}

variable "site_aliases" {
  description = "Extra hostnames on the front-end distribution, covered by the certificate in use. The cutover knob: add the Vercel hostname here (with site_certificate_arn) before its CNAME moves, so CloudFront already accepts the Host when DNS flips. CloudFront aliases and certificate names only: no DNS records are created for them (the A/AAAA records follow site_domain), and with the root's own certificate they must pass the CAA climb on their own."
  type        = list(string)
  default     = []
}

variable "site_certificate_arn" {
  description = "us-east-1 ACM certificate for the front-end and invite distributions. Null issues one in this root for site_domain (+ invite_domain). Set it to the wallet tier's *.<zone> certificate to serve a hostname whose CAA lookup still follows the Vercel CNAME, which blocks issuance here."
  type        = string
  default     = null
}

variable "preview_domain" {
  description = "Wildcard hostname for staging-backed PR previews (frontend.tf), e.g. *.launch.staging.zk.money. Null enables that default on staging and disables previews elsewhere; an empty string disables it explicitly. A dedicated us-east-1 certificate is issued here."
  type        = string
  default     = null

  validation {
    condition     = var.preview_domain == null ? true : var.preview_domain == "" || startswith(var.preview_domain, "*.")
    error_message = "preview_domain must be null, empty, or a wildcard beginning *."
  }
}

variable "invite_domain" {
  description = "Hostname of the bare-domain invite host (invite.tf), the target of INVITE_LINK_BASE_URL. Null uses the per-env default (staging: invite.staging.zk.money; prod: invite.zk.money; dev: invite-aws.dev.zk.money, still parallel to Vercel). An empty string skips it. Needs site_domain: the certificate is shared."
  type        = string
  default     = null
}

variable "apex_domains" {
  description = "Hostnames of the apex landing (apex.tf): one document with the site's OG and Twitter card whose script redirects browsers to the site. The first is the canonical og:url. Null uses the per-env default (prod: zk.money and www.zk.money; none elsewhere). An empty list skips it. Needs site_domain."
  type        = list(string)
  default     = null

  validation {
    condition     = var.apex_domains == null ? true : alltrue([for d in var.apex_domains : can(regex("^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$", d))])
    error_message = "apex_domains must be lowercase hostnames: they are written into the landing's HTML."
  }

  validation {
    condition     = var.apex_domains == null ? true : length(var.apex_domains) == 0 || var.site_domain != ""
    error_message = "apex_domains needs site_domain: the landing redirects to the site and shows its card image."
  }
}

variable "apex_held_domains" {
  description = "apex_domains names that another CloudFront distribution holds. They are left off the apex landing distribution when it is created, get CloudFront's ownership TXT record for a move between accounts, and move in through CloudFront's alias operations (README, \"Cutting the apex over\"). Terraform sets the distribution's aliases only at creation, so after that this list controls only the TXT records. An update of the distribution still sends the aliases read at plan time, so a plan must not be applied across a move. Null uses the per-env default (prod: every apex_domains name; none elsewhere)."
  type        = list(string)
  default     = null
}

variable "apex_shared_validation_domains" {
  description = "apex_domains names whose ACM validation record another root in this account already writes. ACM uses one validation record per name per account, and *.<zone> shares it with <zone>. This root validates the certificate against those records but never writes or deletes them; the certificate's renewal then depends on the other root keeping its record. Null uses the per-env default: on staging and prod, the zone's own name, whose record the app tier's *.<zone> certificates write (iac/modules/app-tier/dns.tf); none elsewhere."
  type        = list(string)
  default     = null
}

variable "apex_certificate_arn" {
  description = "us-east-1 ACM certificate for the apex landing distribution, covering every apex_domains name. Null issues one in this root. Set it to reuse a certificate this account already holds for every apex_domains name; this root then issues no certificate and writes no validation record (README, \"Cutting the apex over\")."
  type        = string
  default     = null
}

variable "basic_auth_required" {
  description = "The parallel front end answers 503 until its KeyValueStore basic-auth key exists (README). Set false only when intentional public access begins."
  type        = bool
  default     = true
}

variable "waf_count_mode" {
  description = "Count the managed rule groups and rate rule instead of blocking. Null blocks in prod and counts elsewhere; set explicitly for an emergency rollout override. Geo enforcement is controlled separately by the environment."
  type        = bool
  default     = null
}

variable "waf_rate_limit_per_5min" {
  description = "Approximate per-IP API/invite request ceiling over 300 seconds, shared by every campaign distribution."
  type        = number
  default     = 2000
  nullable    = false
}

variable "rds_instance_class" {
  description = "Instance class for the staging/prod campaign database (rds.tf; dev has no RDS). One value for both so staging mirrors prod."
  type        = string
  default     = "db.m7g.xlarge"
}

variable "rds_deletion_protection" {
  description = "Deletion protection on the campaign database. Pass false only for an apply that is meant to destroy it."
  type        = bool
  default     = true
}

variable "rds_proxy_enabled" {
  description = "Creates the staging/prod RDS Proxy after its credential secret is populated. Null enables it wherever the campaign database exists; pass false for a greenfield first apply, whose credential secret is still empty, or for a rollback."
  type        = bool
  default     = null
}

variable "database_connection_mode" {
  description = "Selects the Lambda database path. Null follows rds_proxy_enabled: IAM through the proxy where it exists, direct on dev."
  type        = string
  default     = null

  validation {
    condition     = var.database_connection_mode == null ? true : contains(["direct", "rds-proxy-iam"], var.database_connection_mode)
    error_message = "database_connection_mode must be \"direct\" or \"rds-proxy-iam\"."
  }

  # Only an explicit value needs checking: the null default follows rds_proxy_enabled, so it can
  # never select a path the proxy does not serve.
  validation {
    condition     = var.database_connection_mode != "rds-proxy-iam" || (coalesce(var.rds_proxy_enabled, true) && var.environment != "dev")
    error_message = "rds-proxy-iam requires rds_proxy_enabled and a campaign database, so staging or prod."
  }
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

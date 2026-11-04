variable "hosts" {
  description = "Names the distribution serves, apex first; the certificate's domain is the first, the rest are SANs."
  type        = list(string)
}

variable "zone_id" {
  description = "Route 53 zone holding the hosts' alias and validation records."
  type        = string
}

variable "wallet_host" {
  description = "The wallet's host, used as the placeholder origin."
  type        = string
}

variable "comment" {
  description = "Distribution comment."
  type        = string
}

variable "skip_validation_names" {
  description = "Hosts whose ACM validation record another root publishes. A name and its wildcard share one record, so the tier's *.<zone> certificate owns the apex's."
  type        = list(string)
  default     = []
}

variable "hosts_live" {
  description = "Whether the hosts are this distribution's aliases with DNS pointed at it. A host can sit on one distribution per account at a time."
  type        = bool
}

variable "serve_site" {
  description = "Whether non-link requests serve the site from the module's bucket; otherwise they redirect to the wallet's root."
  type        = bool
}

variable "android_apps" {
  description = "Android apps whose Digital Asset Links the apex serves (serve_site only)."
  type = list(object({
    package_name             = string
    sha256_cert_fingerprints = list(string)
  }))
  default = []
}

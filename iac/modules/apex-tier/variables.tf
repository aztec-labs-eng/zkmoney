variable "hosts" {
  description = "Names the distribution serves, apex first; the certificate's domain is the first, the rest are SANs."
  type        = list(string)
}

variable "zone_id" {
  description = "Route 53 zone holding the hosts' alias and validation records."
  type        = string
}

variable "wallet_host" {
  description = "The wallet's host, where short links redirect."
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

variable "android_apps" {
  description = "Android apps whose Digital Asset Links the apex serves."
  type = list(object({
    package_name             = string
    sha256_cert_fingerprints = list(string)
  }))
  default = []
}

variable "ios_apps" {
  description = "iOS app IDs (<team ID>.<bundle ID>) whose web credentials association the apex serves."
  type        = list(string)
  default     = []
}

variable "android_link_apps" {
  description = "Android apps that open the apex's short links as verified app links (Digital Asset Links handle_all_urls)."
  type = list(object({
    package_name             = string
    sha256_cert_fingerprints = list(string)
  }))
  default = []
}

variable "ios_link_apps" {
  description = "iOS app IDs (<team ID>.<bundle ID>) that open the apex's short links as universal links (AASA applinks)."
  type        = list(string)
  default     = []
}

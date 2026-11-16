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

  validation {
    condition = alltrue(flatten([
      for app in var.android_apps : [
        for fingerprint in app.sha256_cert_fingerprints :
        can(regex("^([0-9A-F]{2}:){31}[0-9A-F]{2}$", fingerprint))
      ]
    ]))
    error_message = "Each signing key fingerprint must be a SHA-256 in uppercase hex pairs joined by colons."
  }
}

variable "ios_apps" {
  description = "iOS app IDs (<team ID>.<bundle ID>) whose web credentials association the apex serves."
  type        = list(string)
  default     = []
}

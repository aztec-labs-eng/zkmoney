variable "env" {
  description = "Tier slug: staging | prod. Orthogonal to the L2 network the services point at."
  type        = string
}

variable "service" {
  description = "Service slug, dashed (e.g. account-service, oidc-jwk-cron)."
  type        = string
}

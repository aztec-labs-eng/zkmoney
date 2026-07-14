variable "name" {
  description = "Repository name. Conventionally one per tier (e.g. obsidion-staging), with per-service tag prefixes (`fees-<sha>`, `ens-gateway-<sha>`)."
  type        = string
}

variable "keep_image_count" {
  description = "How many tagged images to retain across all tag prefixes. Bump if you add many services or push frequently — at N services × M-deploys-each, this should comfortably exceed N×M to avoid evicting a service's only live image. Default 500 floors ~6 services × ~5 deploys/week × ~4 weeks with ~4× headroom."
  type        = number
  default     = 500
}

# TODO: callers should pass per-prefix patterns (e.g. ["fees-*", "ens-gateway-*"])
# so each service has its own retention bucket. Default ["*"] is a temporary
# catch-all; bump keep_image_count instead until the caller-side split lands.
variable "tag_pattern_list" {
  description = "ECR lifecycle tagPatternList for the keep-N rule. Default catches all tags; pass per-service prefixes once you have N services to prevent cross-service eviction."
  type        = list(string)
  default     = ["*"]
}

variable "tags" {
  type    = map(string)
  default = {}
}

variable "image_tag_mutability" {
  description = "IMMUTABLE (default) for image repos — every deploy pushes a unique <service>-<sha> tag. MUTABLE only for buildx registry-cache repos, where the cache manifest tag (e.g. `staging-backend`) must be overwritten on every build."
  type        = string
  default     = "IMMUTABLE"

  validation {
    condition     = contains(["IMMUTABLE", "MUTABLE"], var.image_tag_mutability)
    error_message = "image_tag_mutability must be IMMUTABLE or MUTABLE."
  }
}

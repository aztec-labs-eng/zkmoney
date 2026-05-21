variable "namespace" {
  description = "Private DNS suffix, e.g. obsidion-staging.local. Conventionally <name_prefix>.local."
  type        = string
}

variable "vpc_id" {
  type = string
}

variable "description" {
  type    = string
  default = ""
}

variable "tags" {
  type    = map(string)
  default = {}
}

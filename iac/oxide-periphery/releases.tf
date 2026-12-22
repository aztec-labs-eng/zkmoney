# Each service's release inputs. A run sets only the service it releases; every other service keeps the inputs
# recorded on the facts bus by the last run that applied it. A run that sets none changes no service (README.md).

variable "resolver" {
  description = "The resolver operator and its gateway release. Null keeps the recorded one."
  type = object({
    operator_id = string
    gateway = optional(object({
      image_digest            = string
      name_registry_address   = string
      resolver_address        = string
      operator_address        = string
      deposit_token_addresses = list(string)
    }))
  })
  default = null
}

variable "relayers" {
  description = "Releases of the relayers this run changes, keyed by relayer ID. A relayer left out keeps its recorded release."
  type = map(object({
    image_digest             = string
    portal                   = string
    major_version            = string
    rollup_version           = string
    manifest_url             = string
    aztec_node_url_parameter = string
    policy = optional(object({
      payoutTokens   = optional(list(string))
      excludePortals = optional(list(string))
    }), {})
  }))
  default = {}
}

variable "l1_observer" {
  description = "The observer release: its image digest and the app manifest URL. Null keeps the recorded one."
  type = object({
    image_digest = string
    manifest_url = string
  })
  default = null
}

variable "resolver_bootstrap" {
  description = "Run the resolver's database bootstrap host. The provision stage sets it for one apply and then clears it."
  type        = bool
  default     = false
}

data "aws_ssm_parameters_by_path" "release" {
  path      = local.release_path
  recursive = true
}

locals {
  release_path = "${local.periphery_names.factsPath}/release"
  recorded = {
    for name, value in zipmap(data.aws_ssm_parameters_by_path.release.names, nonsensitive(data.aws_ssm_parameters_by_path.release.values)) :
    trimprefix(name, "${local.release_path}/") => value
  }
  # Compared as JSON text, so a release given again unchanged plans no change.
  release = merge(
    local.recorded,
    var.resolver == null ? {} : { resolver = jsonencode(var.resolver) },
    var.l1_observer == null ? {} : { "l1-observer" = jsonencode(var.l1_observer) },
    { for id, relayer in var.relayers : "relayer/${id}" => jsonencode(relayer) },
  )
  releases = {
    resolver    = try(jsondecode(local.release["resolver"]), null)
    l1_observer = try(jsondecode(local.release["l1-observer"]), null)
    relayers    = { for key, value in local.release : trimprefix(key, "relayer/") => jsondecode(value) if startswith(key, "relayer/") }
  }
}

# Written after the services apply, so a failed run leaves the previous record in place. It waits only for the
# services it records, so a gateway release that targets its record plans no other service's drift.
resource "aws_ssm_parameter" "release" {
  for_each = { for key, value in local.release : key => value if !startswith(key, "relayer/") }

  name  = "${local.release_path}/${each.key}"
  type  = "String"
  value = each.value

  lifecycle {
    prevent_destroy = true
  }
  depends_on = [module.oxide_periphery.resolver, module.oxide_periphery.observer]
}

resource "aws_ssm_parameter" "relayer_release" {
  for_each = { for key, value in local.release : trimprefix(key, "relayer/") => value if startswith(key, "relayer/") }

  name  = "${local.release_path}/relayer/${each.key}"
  type  = "String"
  value = each.value

  lifecycle {
    prevent_destroy = true
  }
  depends_on = [module.oxide_periphery.relayers]
}

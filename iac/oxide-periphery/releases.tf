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
      deposit_token_addresses = list(string)
    }))
  })
  default = null
}

variable "relayers" {
  description = "Releases of the relayers this run changes, keyed by relayer ID. A relayer left out keeps its recorded release."
  type = map(object({
    image_digest             = string
    relay_ledger             = string
    relay_vault              = string
    oxide_withdrawer         = string
    enclave_url              = string
    aztec_node_url_parameter = optional(string)
    prover = optional(object({
      instance_type           = string
      data_volume_gb          = number
      agents                  = number
      rollup_version          = string
      proof_submission_target = string
      proving_seconds         = number
    }))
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
    { for id, relayer in var.relayers : "aztec-relayer/${id}" => jsonencode(relayer) },
  )
  releases = {
    resolver    = try(jsondecode(local.release["resolver"]), null)
    l1_observer = try(jsondecode(local.release["l1-observer"]), null)
    relayers    = { for key, value in local.release : trimprefix(key, "aztec-relayer/") => jsondecode(value) if startswith(key, "aztec-relayer/") }
  }
  # A record under relayer/ is a draining oxide-relayer's, which this root no longer manages (services.md).
  draining_relayer_ids = [for key in keys(local.recorded) : trimprefix(key, "relayer/") if startswith(key, "relayer/")]
}

# Written after the services apply, so a failed run leaves the previous record in place. It waits only for the
# services it records, so a gateway release that targets its record plans no other service's drift.
resource "aws_ssm_parameter" "release" {
  for_each = { for key, value in local.release : key => value if !startswith(key, "relayer/") && !startswith(key, "aztec-relayer/") }

  name  = "${local.release_path}/${each.key}"
  type  = "String"
  value = each.value

  lifecycle {
    prevent_destroy = true
  }
  depends_on = [module.oxide_periphery.resolver, module.oxide_periphery.observer]
}

resource "aws_ssm_parameter" "aztec_relayer_release" {
  for_each = { for key, value in local.release : trimprefix(key, "aztec-relayer/") => value if startswith(key, "aztec-relayer/") }

  name  = "${local.release_path}/aztec-relayer/${each.key}"
  type  = "String"
  value = each.value

  lifecycle {
    prevent_destroy = true
    # The two would share every AWS name: zkmoney-relayer-<target>-<relayer_id>.
    precondition {
      condition     = !contains(local.draining_relayer_ids, each.key)
      error_message = "Relayer ID ${each.key} belongs to a draining oxide-relayer. Choose another ID, or terminate that relayer first (iac/modules/oxide-periphery/relayer/README.md)."
    }
  }
  depends_on = [module.oxide_periphery.relayers]
}

# The records of the draining oxide-relayers stay in SSM, unmanaged, and reserve their relayer IDs.
removed {
  from = aws_ssm_parameter.relayer_release
  lifecycle { destroy = false }
}

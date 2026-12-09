variable "playground_relayers" {
  description = "Persistent playground worker slots. Keep stopped slots here so their signers and SQLite volumes survive."
  type = map(object({
    rollup_version = string
    portal         = string
    manifest_url   = string
    image_digest   = string
  }))
  default = {}

  validation {
    condition = alltrue([
      for id, worker in var.playground_relayers :
      (
        (id == "shared-${worker.rollup_version}" &&
        worker.manifest_url == "https://cdn.plyg.zk.money/manifest/v6/playgrounds/rollups/${worker.rollup_version}/releases.json") ||
        (can(regex("^dedicated-[a-z]([a-z0-9-]{0,6}[a-z0-9])?$", id)) &&
        can(regex("^https://cdn\\.plyg\\.zk\\.money/manifest/v6/plyg-${trimprefix(id, "dedicated-")}/revisions/[0-9a-f]{64}\\.json$", worker.manifest_url)))
      )
    ])
    error_message = "Relayer slots must identify the shared rollup or exact dedicated playground channel."
  }
}

module "playground_relayer" {
  source   = "../../modules/oxide-periphery/relayer"
  for_each = var.playground_relayers

  aws_region       = var.aws_region
  environment      = "plyg"
  target           = "plyg"
  ssm_prefix       = "/obsidion/plyg"
  relayer_id       = each.key
  major_version    = "6"
  rollup_version   = each.value.rollup_version
  portal           = each.value.portal
  manifest_url     = each.value.manifest_url
  image_digest     = each.value.image_digest
  playground_modes = startswith(each.key, "shared-") ? "l1-operations" : "l1-operations,fpc-funding"

  network = {
    vpc_id             = module.core.vpc_id
    public_subnet_ids  = module.core.public_subnet_ids
    service_subnet_ids = module.core.private_subnet_ids
  }
  repository                 = { url = module.ecr.url, arn = module.ecr.arn }
  use_shared_runtime_secrets = false
  shared_secret_arns         = {}
  shared_secrets_kms_key_arn = null
  otel_collector             = null
  depends_on                 = [data.aws_caller_identity.current]
}

output "playground_relayers" {
  value = {
    for id, host in module.playground_relayer : id => {
      instance_id            = host.instance_id
      state_volume_id        = host.state_volume_id
      secret_arns            = host.secret_arns
      release_parameter_name = host.release_parameter_name
      image_uri              = host.image_uri
      log_group_name         = host.log_group_name
    }
  }
}

variable "target" {
  description = "The wallet target: dev, devnext, staging or prod. Every AWS name follows it."
  type        = string
}

variable "oxide_environment" {
  description = "The target's Oxide environment: v6-dev, devnext, v6-staging or v6-prod. Metrics and their alarms are labeled with it."
  type        = string
}

variable "tier" {
  description = "The wallet tier whose account the target lives in: dev, staging or prod."
  type        = string
}

variable "ssm_prefix" {
  description = "The target's SSM path, <ssmPrefix>/oxide-periphery/<target>, under the tier root that targets/<target>.json names as ssmPrefix."
  type        = string
}

variable "account_id" { type = string }
variable "region" { type = string }

variable "zone_name" {
  description = "The tier's public zone. The resolver gateway answers at <operator_id>.<zone_name>, or at <operator_id>.<target>.<zone_name> for a target not named like its tier."
  type        = string
}

variable "alarm_topic_arn" {
  description = "SNS topic the services' alarms and the collector heartbeat notify."
  type        = string
}

variable "resolver" {
  description = "The resolver operator and, once its image and contracts exist, its gateway release. Null runs no resolver."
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

variable "resolver_bootstrap" {
  description = "Run the resolver's database bootstrap host. True only during the provision stage."
  type        = bool
  default     = false
}

variable "resolver_gateway_capacity" {
  description = "The gateway's capacity: the resolverGateway field of the environment's profile."
  type = object({
    reserved_concurrency    = number
    provisioned_concurrency = number
    api_rate_limit          = number
    api_burst_limit         = number
  })
}

variable "relayers" {
  description = "Release of each relayer, keyed by relayer ID: its image, the contracts and enclave of the deployment it serves, and its prover node."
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

variable "aztec_network" {
  description = "The target's Aztec network, which a relayer's prover node joins: the target's network, l1ChainId and oxidePeriphery.chain.registryAddress (targets/<target>.json)."
  type = object({
    name             = string
    l1_chain_id      = number
    registry_address = string
  })
}

variable "l1_observer" {
  description = "The observer image and the app manifest it reads. Null creates its substrate only."
  type = object({
    image_digest = string
    manifest_url = string
  })
  default = null
}

variable "l1_observer_token_symbols" {
  description = "Token symbols that get the observer's token balance alarms: the target's oxidePeriphery.l1ObserverTokenSymbols (targets/<target>.json)."
  type        = list(string)
}

variable "global_otel_endpoint" {
  description = "The global Aztec collector the environment's collector also forwards to. Null keeps it CloudWatch-only."
  type        = string
  default     = null
}

variable "permissions_boundary_arn" {
  description = "Permissions boundary of every IAM role the services create. Null leaves the roles without one."
  type        = string
  default     = null
}

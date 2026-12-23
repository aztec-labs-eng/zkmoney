variable "aws_region" { type = string }
variable "environment" {
  description = "The target's Oxide environment. The hosts' health metrics carry it."
  type        = string
  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{0,14}[a-z0-9]$", var.environment))
    error_message = "environment must be a 2-16 character lowercase DNS label ending with a letter or digit."
  }
}
variable "target" {
  description = "The wallet target. Every AWS name follows it; metrics keep the Oxide environment."
  type        = string
}
variable "relayer_id" {
  type = string
  validation {
    # The unit ID grammar of the deployer's src/lib/unit_id.ts.
    condition     = can(regex("^[a-z0-9]([a-z0-9-]*[a-z0-9])?$", var.relayer_id)) && length(var.relayer_id) <= 32
    error_message = "relayer_id must be a lowercase DNS label, at most 32 characters."
  }
}
variable "ssm_prefix" {
  description = "SSM path of the target, /obsidion/<tier>/oxide-periphery/<target>."
  type        = string
}

variable "image_digest" {
  description = "Digest of the relayer image in the repository."
  type        = string
  validation {
    condition     = can(regex("^sha256:[a-f0-9]{64}$", var.image_digest))
    error_message = "image_digest must be an immutable sha256 digest."
  }
}
variable "relay_ledger" {
  description = "The deployment's RelayLedger on L2: the manifest entry's relayLedger."
  type        = string
  validation {
    condition     = can(regex("^0x[0-9a-fA-F]{64}$", var.relay_ledger))
    error_message = "relay_ledger must be a 32-byte Aztec address."
  }
}
variable "relay_vault" {
  description = "The RelayVault on L1: the manifest entry's relayVault."
  type        = string
  validation {
    condition     = can(regex("^0x[0-9a-fA-F]{40}$", var.relay_vault))
    error_message = "relay_vault must be a 20-byte Ethereum address."
  }
}
variable "oxide_withdrawer" {
  description = "The OxideWithdrawer on L1: the manifest entry's oxideWithdrawer."
  type        = string
  validation {
    condition     = can(regex("^0x[0-9a-fA-F]{40}$", var.oxide_withdrawer))
    error_message = "oxide_withdrawer must be a 20-byte Ethereum address."
  }
}
variable "enclave_url" {
  description = "The deployment's Oxide enclave, which signs withdrawal finalizations: the manifest entry's enclaveUrl."
  type        = string
  validation {
    condition     = can(regex("^https://[^/@?#]+($|/)", var.enclave_url)) && !strcontains(var.enclave_url, "@")
    error_message = "enclave_url must be credential-free HTTPS."
  }
}
variable "aztec_node_url_parameter" {
  description = "SSM String parameter that holds the URL of the Aztec node the relayer scans. The relayer sends no API key, so the node must need none. Null scans the unit's prover node."
  type        = string
  default     = null
  validation {
    condition     = var.aztec_node_url_parameter == null ? true : can(regex("^/[A-Za-z0-9/._-]+$", var.aztec_node_url_parameter)) && !strcontains(var.aztec_node_url_parameter, "..")
    error_message = "aztec_node_url_parameter must be an absolute SSM parameter name."
  }
}
variable "prover" {
  description = "The unit's prover node, which earns latency tips. Its size has no default: an operator measures it for the network. Null runs no prover node, and the relayer earns no latency tips."
  type = object({
    instance_type  = string
    data_volume_gb = number
    # The proving agents that run inside the node.
    agents = number
    # The deployment's rollup: the manifest entry's rollupVersion.
    rollup_version = string
    # The vault's TIMESTAMPER, which the node sends its proofs through.
    proof_submission_target = string
    # The relayer's PROVING_SECONDS: how long a proof takes to land on L1.
    proving_seconds = number
  })
  default = null
  validation {
    condition = var.prover == null ? true : alltrue([
      can(regex("^[a-z][a-z0-9-]*\\.[a-z0-9-]+$", var.prover.instance_type)),
      var.prover.data_volume_gb >= 20 && var.prover.data_volume_gb == floor(var.prover.data_volume_gb),
      var.prover.agents >= 1 && var.prover.agents == floor(var.prover.agents),
      can(regex("^(0|[1-9][0-9]*)$", var.prover.rollup_version)),
      can(regex("^0x[0-9a-fA-F]{40}$", var.prover.proof_submission_target)),
      var.prover.proving_seconds >= 60 && var.prover.proving_seconds <= 3600 && var.prover.proving_seconds == floor(var.prover.proving_seconds),
    ])
    error_message = "prover needs an EC2 instance type, a data volume of at least 20 GB, at least 1 agent, a decimal rollup version, a 20-byte proof submission target and 60 to 3600 proving seconds."
  }
}
variable "aztec_network" {
  description = "The target's Aztec network, from targets/<target>.json: network, l1ChainId and oxidePeriphery.chain.registryAddress."
  type = object({
    name             = string
    l1_chain_id      = number
    registry_address = string
  })
  validation {
    condition     = can(regex("^[a-z][a-z0-9-]*$", var.aztec_network.name)) && var.aztec_network.l1_chain_id >= 1 && can(regex("^0x[0-9a-fA-F]{40}$", var.aztec_network.registry_address))
    error_message = "aztec_network needs a network name, an L1 chain ID and a 20-byte registry address."
  }
}

variable "instance_type" {
  description = "The relayer host. The relayer needs at most 1 CPU and 1 GiB, the limits of aztec-relay's Helm chart."
  type        = string
  default     = "t3.small"
}
variable "host_az_index" {
  type    = number
  default = 0
  validation {
    condition     = contains([0, 1], var.host_az_index)
    error_message = "host_az_index must be 0 or 1."
  }
}
variable "volume_size_gb" {
  description = "The relayer's state volume. Its state is one JSON file."
  type        = number
  default     = 10
  validation {
    condition     = var.volume_size_gb >= 1 && var.volume_size_gb == floor(var.volume_size_gb)
    error_message = "volume_size_gb must be a positive integer."
  }
}
variable "root_volume_size_gb" {
  description = "The root volume of each host: the OS and the service images."
  type        = number
  default     = 40
  validation {
    condition     = var.root_volume_size_gb >= 30 && var.root_volume_size_gb == floor(var.root_volume_size_gb)
    error_message = "root_volume_size_gb must be an integer of at least 30."
  }
}
variable "egress_tcp_ports" {
  description = "TCP ports the relayer host reaches on the internet: its L1 RPC, the enclave, Flashbots, OFAC's list and AWS."
  type        = list(number)
  default     = [443]
  validation {
    condition     = contains(var.egress_tcp_ports, 443) && alltrue([for port in var.egress_tcp_ports : port >= 1 && port <= 65535 && port == floor(port)])
    error_message = "egress_tcp_ports must include 443 and contain valid TCP ports."
  }
}
variable "log_retention_days" {
  type    = number
  default = 30
}
variable "alarm_topic_arn" {
  type    = string
  default = null
}
variable "disk_free_alarm_gb" {
  description = "The relayer's state volume alarms below this much free space."
  type        = number
  default     = 1
  validation {
    condition     = var.disk_free_alarm_gb > 0
    error_message = "disk_free_alarm_gb must be positive."
  }
}

variable "network" {
  description = "The tier's app VPC. The hosts run in service_subnet_ids[host_az_index]."
  type = object({
    vpc_id             = string
    public_subnet_ids  = list(string)
    service_subnet_ids = list(string)
  })
}
variable "repository" {
  description = "ECR repository of the relayer image."
  type = object({
    url = string
    arn = string
  })
}
variable "shared_secret_arns" {
  description = "Shared Secrets Manager containers of the Oxide environment, keyed by the ref names in env.json."
  type        = map(string)
}
variable "shared_secrets_kms_key_arn" { type = string }
variable "permissions_boundary_arn" {
  description = "Permissions boundary of every IAM role here. Null leaves the roles without one."
  type        = string
  default     = null
}

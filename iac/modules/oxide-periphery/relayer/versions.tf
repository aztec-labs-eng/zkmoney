terraform {
  required_version = ">= 1.10.0"
  required_providers {
    aws = { source = "hashicorp/aws", version = "~> 6.0" }
  }
}

locals {
  # Every resource name starts with the unit's full name. Names with an AWS limit of 64 characters or fewer use
  # the short form: the full name when it fits in 24 characters, otherwise a hashed prefix of it.
  name      = "zkmoney-relayer-${var.target}-${var.relayer_id}"
  short     = length(local.name) <= 24 ? local.name : "${substr(local.name, 0, 17)}-${substr(sha1(local.name), 0, 6)}"
  image_uri = "${var.repository.url}@${var.image_digest}"

  # docker.io/azteclabs/aztec:6.0.0, the release @aztec-labs/* is pinned to. Bump both together.
  aztec_image = "docker.io/azteclabs/aztec@sha256:59b10cc8e89bb9226db1f771a5abbe5d5f8d71483c00c7472187e6ddc7adab8d"

  # Both hosts read the release at every service start. The name and ARN are literals, so the release can name the
  # prover host's address while the prover host's policy names the release.
  release_parameter     = "${var.ssm_prefix}/relayer/${var.relayer_id}/release"
  release_parameter_arn = "arn:aws:ssm:${var.aws_region}:${data.aws_caller_identity.current.account_id}:parameter${local.release_parameter}"
  # The release pipeline writes the relayer's L1 address here, as env.json's RELAYER_L1_ADDRESS.
  relayer_address_parameter = "${var.ssm_prefix}/deploy/${var.relayer_id}/RELAYER_L1_ADDRESS"

  metrics_namespace = "AztecRelay/Relayer"
}

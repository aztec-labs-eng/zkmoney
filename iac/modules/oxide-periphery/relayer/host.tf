locals {
  # Reviewed public x86_64 Amazon Linux 2023 host image for each region.
  host_ami_ids = {
    eu-west-2 = "ami-0506d85c3cdb18989" # al2023-ami-2023.12.20260928.0-kernel-6.18-x86_64
    us-east-1 = "ami-04b938437b69a2c9c" # al2023-ami-2023.12.20261026.1-kernel-6.18-x86_64
  }
  host_ami_id = lookup(local.host_ami_ids, var.aws_region, "")

  relayer_services = [
    { name = "aztec-relayer", description = "aztec-relay relayer", ecr = true, command = "", after = "" },
  ]
  relayer_mount = "/var/lib/aztec-relayer"
}

data "aws_subnet" "service" {
  id = var.network.service_subnet_ids[var.host_az_index]
}

resource "aws_ssm_parameter" "release" {
  name = local.release_parameter
  type = "String"
  value = jsonencode({
    image_uri                = local.image_uri
    relay_ledger             = lower(var.relay_ledger)
    relay_vault              = lower(var.relay_vault)
    oxide_withdrawer         = lower(var.oxide_withdrawer)
    enclave_url              = var.enclave_url
    aztec_node_url_parameter = var.aztec_node_url_parameter
    prover = var.prover == null ? null : {
      image                   = local.aztec_image
      host                    = aws_instance.prover[0].private_ip
      agents                  = var.prover.agents
      network                 = var.aztec_network.name
      l1_chain_id             = var.aztec_network.l1_chain_id
      registry_address        = lower(var.aztec_network.registry_address)
      rollup_version          = var.prover.rollup_version
      proof_submission_target = lower(var.prover.proof_submission_target)
      proving_seconds         = var.prover.proving_seconds
    }
  })
  description = "Nonsecret relayer release settings; never put credentials in this parameter"

  lifecycle {
    precondition {
      condition     = var.aztec_node_url_parameter != null || var.prover != null
      error_message = "The relayer needs an Aztec node: set aztec_node_url_parameter or give it a prover node."
    }
  }
}

resource "aws_ebs_volume" "state" {
  availability_zone = data.aws_subnet.service.availability_zone
  size              = var.volume_size_gb
  type              = "gp3"
  encrypted         = true
  lifecycle { prevent_destroy = true }
  tags = { Name = "${local.name}-state" }
}

resource "aws_instance" "relayer" {
  ami                         = local.host_ami_id
  instance_type               = var.instance_type
  subnet_id                   = data.aws_subnet.service.id
  vpc_security_group_ids      = [aws_security_group.relayer.id]
  iam_instance_profile        = aws_iam_instance_profile.relayer.name
  associate_public_ip_address = false
  user_data_replace_on_change = true
  # Gzipped, because EC2 takes at most 16 KB of user data.
  user_data_base64 = base64gzip(templatefile("${path.module}/templates/host-user-data.sh.tftpl", {
    volume_id = replace(aws_ebs_volume.state.id, "-", "")
    region    = var.aws_region
    log_group = aws_cloudwatch_log_group.relayer.name
    mount     = local.relayer_mount
    services  = local.relayer_services
    host      = file("${path.module}/templates/host.mjs")
    bootstrap = jsonencode({
      region            = var.aws_region
      environment       = var.environment
      namespace         = local.metrics_namespace
      release_parameter = local.release_parameter
      secret_arns       = { for name in ["l1-rpc-url", "l1-private-key", "prover-node-api-key"] : name => local.secret_arns[name] }
      probe             = { mount = local.relayer_mount, units = [for service in local.relayer_services : "${service.name}.service"] }
    })
  }))
  metadata_options { http_tokens = "required" }
  root_block_device {
    encrypted   = true
    volume_type = "gp3"
    volume_size = var.root_volume_size_gb
  }
  tags       = { Name = "${local.name}-host" }
  depends_on = [aws_iam_role_policy.relayer, aws_iam_role_policy_attachment.ssm]

  lifecycle {
    precondition {
      condition     = contains(keys(local.host_ami_ids), var.aws_region)
      error_message = "No reviewed host AMI is pinned for ${var.aws_region}; review and pin a regional AMI before deploying there."
    }
  }
}

resource "aws_volume_attachment" "state" {
  device_name                    = "/dev/sdf"
  volume_id                      = aws_ebs_volume.state.id
  instance_id                    = aws_instance.relayer.id
  stop_instance_before_detaching = true
}

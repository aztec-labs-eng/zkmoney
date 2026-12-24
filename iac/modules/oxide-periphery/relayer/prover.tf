# The unit's prover node, which the relayer asks for partial epoch proofs when latency tips pay for them
# (vendor/aztec-relay/yarn-project/relayer/README.md, "Latency tips"). One host runs the Aztec image twice: a prover
# broker, and a prover node whose proving agents run inside it. The node sits in a private subnet and dials its peers.
locals {
  prover_services = [
    { name = "aztec-prover-broker", description = "Aztec prover broker", ecr = false, command = " start --prover-broker", after = "" },
    { name = "aztec-prover-node", description = "Aztec prover node", ecr = false, command = " start --prover-node", after = " aztec-prover-broker.service" },
  ]
  prover_mount = "/var/lib/aztec-prover"
}

# The chain data, the broker's jobs and the proving scratch space. A node without it syncs again from a snapshot.
resource "aws_ebs_volume" "prover_data" {
  count = var.prover == null ? 0 : 1

  availability_zone = data.aws_subnet.service.availability_zone
  size              = var.prover.data_volume_gb
  type              = "gp3"
  encrypted         = true
  tags              = { Name = "${local.name}-prover-data" }
}

resource "aws_instance" "prover" {
  count = var.prover == null ? 0 : 1

  ami                         = local.host_ami_id
  instance_type               = var.prover.instance_type
  subnet_id                   = data.aws_subnet.service.id
  vpc_security_group_ids      = [aws_security_group.prover[0].id]
  iam_instance_profile        = aws_iam_instance_profile.prover[0].name
  associate_public_ip_address = false
  user_data_replace_on_change = true
  # Gzipped, because EC2 takes at most 16 KB of user data.
  user_data_base64 = base64gzip(templatefile("${path.module}/templates/host-user-data.sh.tftpl", {
    volume_id = replace(aws_ebs_volume.prover_data[0].id, "-", "")
    region    = var.aws_region
    log_group = aws_cloudwatch_log_group.prover[0].name
    mount     = local.prover_mount
    services  = local.prover_services
    host      = file("${path.module}/templates/host.mjs")
    bootstrap = jsonencode({
      region                    = var.aws_region
      environment               = var.environment
      namespace                 = local.metrics_namespace
      release_parameter         = local.release_parameter
      relayer_address_parameter = local.relayer_address_parameter
      secret_arns               = { for name in ["prover-l1-rpc-url", "prover-publisher-key", "prover-node-api-key"] : name => local.secret_arns[name] }
      probe = {
        mount      = local.prover_mount
        units      = [for service in local.prover_services : "${service.name}.service"]
        status_url = "http://127.0.0.1:8080/status"
      }
    })
  }))
  metadata_options { http_tokens = "required" }
  root_block_device {
    encrypted   = true
    volume_type = "gp3"
    volume_size = var.root_volume_size_gb
  }
  tags       = { Name = "${local.name}-prover" }
  depends_on = [aws_iam_role_policy.prover, aws_iam_role_policy_attachment.prover_ssm]

  lifecycle {
    precondition {
      condition     = contains(keys(local.host_ami_ids), var.aws_region)
      error_message = "No reviewed host AMI is pinned for ${var.aws_region}; review and pin a regional AMI before deploying there."
    }
  }
}

resource "aws_volume_attachment" "prover_data" {
  count = var.prover == null ? 0 : 1

  device_name                    = "/dev/sdf"
  volume_id                      = aws_ebs_volume.prover_data[0].id
  instance_id                    = aws_instance.prover[0].id
  stop_instance_before_detaching = true
}

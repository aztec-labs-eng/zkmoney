locals {
  # Reviewed public x86_64 Amazon Linux 2023 host image for each region.
  relayer_host_ami_ids = {
    eu-west-2 = "ami-0506d85c3cdb18989" # al2023-ami-2023.12.20260928.0-kernel-6.18-x86_64
    us-east-1 = "ami-04b938437b69a2c9c" # al2023-ami-2023.12.20261026.1-kernel-6.18-x86_64
  }
  relayer_host_ami_id = lookup(local.relayer_host_ami_ids, var.aws_region, "")
  prepare             = file("${path.module}/templates/relayer-prepare.mjs")
  permanent_prepare = replace(
    replace(local.prepare, "/  const node = [^\\n]+\\n|node\\?\\.(url|apiKey) \\?\\? /", ""),
    "release.modes ?? 'l1-operations,fpc-funding'", "'l1-operations,fpc-funding'"
  )
}

data "aws_subnet" "service" {
  id = local.network.service_subnet_ids[var.host_az_index]
}

resource "aws_ssm_parameter" "release" {
  name = "${var.ssm_prefix}/relayer/${var.relayer_id}/release"
  type = "String"
  value = jsonencode(merge({
    image_uri             = local.image_uri
    manifest_url          = var.manifest_url
    portal                = lower(var.portal)
    payout_tokens         = var.policy.payoutTokens
    exclude_portals       = var.policy.excludePortals
    allow_unprofitable    = var.allow_unprofitable
    otel_metrics_endpoint = var.otel_collector == null ? null : var.otel_collector.metrics_endpoint_url
  }, var.playground_modes == null ? {} : { modes = var.playground_modes }))
  description = "Nonsecret relayer release settings; never put credentials in this parameter"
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
  ami                         = local.relayer_host_ami_id
  instance_type               = var.instance_type
  subnet_id                   = data.aws_subnet.service.id
  vpc_security_group_ids      = [aws_security_group.relayer.id]
  iam_instance_profile        = aws_iam_instance_profile.relayer.name
  associate_public_ip_address = false
  user_data_replace_on_change = true
  user_data = templatefile("${path.module}/templates/relayer-user-data.sh.tftpl", {
    volume_id   = replace(aws_ebs_volume.state.id, "-", "")
    region      = var.aws_region
    log_group   = aws_cloudwatch_log_group.relayer.name
    bootstrap   = jsonencode({ region = var.aws_region, environment = var.environment, release_parameter = aws_ssm_parameter.release.name, aztec_node_url_parameter = var.aztec_node_url_parameter, secret_arns = local.secret_arns })
    prepare     = var.playground_modes == null ? local.permanent_prepare : "${local.prepare}\n${file("${path.module}/templates/playground-node.mjs")}"
    probe       = file("${path.module}/templates/relayer-probe.mjs")
    environment = var.environment
  })
  metadata_options { http_tokens = "required" }
  root_block_device {
    encrypted   = true
    volume_type = "gp3"
    volume_size = var.root_volume_size_gb
  }
  tags       = { Name = "${local.name}-host" }
  depends_on = [aws_iam_role_policy.relayer, aws_iam_role_policy_attachment.ssm, terraform_data.input_guardrails, terraform_data.namespace]
}

resource "aws_volume_attachment" "state" {
  device_name                    = "/dev/sdf"
  volume_id                      = aws_ebs_volume.state.id
  instance_id                    = aws_instance.relayer.id
  stop_instance_before_detaching = true
}

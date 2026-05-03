# Single-VM dev host for the docker-compose backend stack.
#
# Ubuntu 22.04 + Docker, no SSH (SSM Session Manager only). Inbound on the
# service port range is restricted to CloudFront's origin-facing prefix list,
# so the box is reachable only as a CloudFront origin — no direct internet
# exposure.
#
# Replaces the externally-provisioned `dev_instance_id` input the dev env
# composition used to take. After this module lands, `terraform apply` from
# iac/envs/dev/ creates the VM as part of the same plan that creates the
# OIDC role and the secret shells.

# Canonical's owner ID. AMI filter pinned to amd64 server images so we don't
# accidentally pick up an arm64 build (t3.* is x86_64).
data "aws_ami" "ubuntu" {
  most_recent = true
  owners      = ["099720109477"]

  filter {
    name   = "name"
    values = ["ubuntu/images/hvm-ssd/ubuntu-jammy-22.04-amd64-server-*"]
  }

  filter {
    name   = "virtualization-type"
    values = ["hvm"]
  }

  filter {
    name   = "architecture"
    values = ["x86_64"]
  }
}

# Default VPC + a default-for-AZ public subnet. The dev tier doesn't run a
# VPC module — putting the host in the default VPC keeps the IaC surface
# minimal. Inbound is locked down via SG, not via subnet topology.
data "aws_vpc" "default" {
  default = true
}

data "aws_subnets" "default_public" {
  filter {
    name   = "vpc-id"
    values = [data.aws_vpc.default.id]
  }

  filter {
    name   = "default-for-az"
    values = ["true"]
  }
}

# CloudFront's managed list of origin-facing IP ranges. Same name in every
# region. Restricting inbound 5010-8082 to this list means the compose
# services are reachable only when traffic enters via CloudFront.
data "aws_ec2_managed_prefix_list" "cloudfront_origin" {
  name = "com.amazonaws.global.cloudfront.origin-facing"
}

# ─── IAM ─────────────────────────────────────────────────────────────────────

data "aws_iam_policy_document" "ec2_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["ec2.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "this" {
  name               = "${var.name_prefix}-host"
  assume_role_policy = data.aws_iam_policy_document.ec2_assume.json
  tags               = var.tags
}

# Lets the SSM agent register and pull commands. The deploy workflow's OIDC
# role separately holds ssm:SendCommand; this side is just the receiving end.
resource "aws_iam_role_policy_attachment" "ssm_core" {
  role       = aws_iam_role.this.name
  policy_arn = "arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore"
}

# Services on the host pull their runtime bundles from Secrets Manager via
# the loader at packages/backend/src/secrets/. The deploy workflow also reads
# zk_money/dev/compose/env to materialize .env.dev. Both paths come through
# this instance profile; scope is the dev-tier prefix only.
data "aws_iam_policy_document" "secrets_read" {
  statement {
    actions = [
      "secretsmanager:GetSecretValue",
      "secretsmanager:DescribeSecret",
    ]
    resources = ["arn:aws:secretsmanager:${var.aws_region}:*:secret:zk_money/dev/*"]
  }
}

resource "aws_iam_role_policy" "secrets_read" {
  name   = "${var.name_prefix}-host-secrets-read"
  role   = aws_iam_role.this.id
  policy = data.aws_iam_policy_document.secrets_read.json
}

resource "aws_iam_instance_profile" "this" {
  name = "${var.name_prefix}-host"
  role = aws_iam_role.this.name
  tags = var.tags
}

# ─── Networking ──────────────────────────────────────────────────────────────

resource "aws_security_group" "this" {
  name_prefix = "${var.name_prefix}-host-"
  description = "dev host: SSM-only management; service ports reachable only from CloudFront origin-facing range"
  vpc_id      = data.aws_vpc.default.id

  # Compose services bind in the 5010-8082 range (email-registry 5010,
  # paylink-storage 5020, ens-gateway 5030, fees 5040, sender-discovery 5050,
  # address-registry 8082). Inbound is scoped to the CloudFront origin prefix
  # list — no port 22 rule by design.
  ingress {
    description     = "CloudFront → backend services"
    from_port       = 5010
    to_port         = 8082
    protocol        = "tcp"
    prefix_list_ids = [data.aws_ec2_managed_prefix_list.cloudfront_origin.id]
  }

  egress {
    description = "Outbound any (Aztec node, L1 RPC, package mirrors, AWS APIs)"
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }

  tags = merge(var.tags, { Name = "${var.name_prefix}-host-sg" })

  lifecycle { create_before_destroy = true }
}

# ─── Compute ─────────────────────────────────────────────────────────────────

resource "aws_instance" "this" {
  ami                    = data.aws_ami.ubuntu.id
  instance_type          = var.instance_type
  subnet_id              = tolist(data.aws_subnets.default_public.ids)[0]
  iam_instance_profile   = aws_iam_instance_profile.this.name
  vpc_security_group_ids = [aws_security_group.this.id]
  user_data              = file("${path.module}/cloud-init.yml")

  # The compose stack builds Docker images on the host (no registry), so the
  # root volume holds layer cache, builder context, and pgdata. Encrypt the
  # volume since ZK key material lands here at runtime via Secrets Manager.
  root_block_device {
    volume_size           = var.root_volume_size
    volume_type           = "gp3"
    delete_on_termination = true
    encrypted             = true
  }

  metadata_options {
    http_tokens                 = "required"
    http_endpoint               = "enabled"
    http_put_response_hop_limit = 2
  }

  tags = merge(var.tags, { Name = "${var.name_prefix}-host" })

  # Don't churn the host every time Canonical publishes a new Ubuntu 22.04
  # AMI. Operators reroll the host explicitly (taint or destroy) when a
  # security update warrants it. Cloud-init / user_data changes still
  # replace the instance — that's intentional, since they're usually a
  # bootstrap-shape change.
  lifecycle {
    ignore_changes = [ami]
  }
}

resource "aws_eip" "this" {
  domain = "vpc"
  tags   = merge(var.tags, { Name = "${var.name_prefix}-host-eip" })
}

resource "aws_eip_association" "this" {
  instance_id   = aws_instance.this.id
  allocation_id = aws_eip.this.id
}

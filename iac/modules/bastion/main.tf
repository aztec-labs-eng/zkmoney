# SSM-only bastion for hitting RDS (and any other private-subnet ops).
#
# No inbound rules. Access is via SSM Session Manager — no SSH keys, no port 22.
# Lives in a private subnet; reaches SSM via NAT. Smallest instance class so this
# is ~$3/mo when running. Stop it between bootstrap windows if cost matters.

data "aws_ssm_parameter" "al2023_arm" {
  name = "/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-arm64"
}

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
  name               = "${var.name_prefix}-bastion"
  assume_role_policy = data.aws_iam_policy_document.ec2_assume.json
  tags               = var.tags
}

resource "aws_iam_role_policy_attachment" "ssm_core" {
  role       = aws_iam_role.this.name
  policy_arn = "arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore"
}

# The bootstrap script reads the RDS master secret + writes per-service runtime
# secrets back. Scoped to the project's secret prefix.
data "aws_iam_policy_document" "secrets" {
  statement {
    actions   = ["secretsmanager:GetSecretValue", "secretsmanager:DescribeSecret", "secretsmanager:PutSecretValue", "secretsmanager:UpdateSecret"]
    resources = ["arn:aws:secretsmanager:*:*:secret:zk_money/*", "arn:aws:secretsmanager:*:*:secret:rds!*"]
  }
}

resource "aws_iam_role_policy" "secrets" {
  name   = "${var.name_prefix}-bastion-secrets"
  role   = aws_iam_role.this.id
  policy = data.aws_iam_policy_document.secrets.json
}

resource "aws_iam_instance_profile" "this" {
  name = "${var.name_prefix}-bastion"
  role = aws_iam_role.this.name
  tags = var.tags
}

resource "aws_security_group" "this" {
  name_prefix = "${var.name_prefix}-bastion-"
  description = "Bastion — egress only"
  vpc_id      = var.vpc_id

  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }

  tags = merge(var.tags, { Name = "${var.name_prefix}-bastion-sg" })

  lifecycle { create_before_destroy = true }
}

resource "aws_instance" "this" {
  ami           = data.aws_ssm_parameter.al2023_arm.value
  instance_type = var.instance_type
  subnet_id     = var.subnet_id

  iam_instance_profile   = aws_iam_instance_profile.this.name
  vpc_security_group_ids = [aws_security_group.this.id]

  metadata_options {
    http_tokens                 = "required"
    http_endpoint               = "enabled"
    http_put_response_hop_limit = 2
  }

  user_data = <<-EOF
    #!/bin/bash
    set -e
    dnf install -y postgresql16 jq
  EOF

  tags = merge(var.tags, { Name = "${var.name_prefix}-bastion" })
}

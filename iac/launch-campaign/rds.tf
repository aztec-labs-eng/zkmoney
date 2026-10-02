# Dedicated Postgres for staging/prod: a small VPC with private RDS, both Lambdas joined to it,
# and a NAT gateway for their internet egress (xAI, X API, AWS APIs). Dev stays on Neon (cheap),
# so none of this exists there; staging runs the smallest class. The master password is
# RDS-managed (rotating, used only by the operator through the bastion tunnel); the app connects
# as a static role the operator creates, and DATABASE_URL reaches the Lambdas via the campaign
# secrets like every other environment. See the README's database section for the bring-up.

locals {
  rds_enabled = contains(["staging", "prod"], var.environment)
  # Not db.t4g.micro: RDS reports no capacity for it in the staging instance's AZ (us-east-1b).
  rds_instance_class = var.environment == "prod" ? "db.m7g.xlarge" : "db.t3.micro"
  vpc_cidr           = "10.84.0.0/16"
  # Two AZs: RDS subnet groups require them even single-AZ.
  private_cidrs = ["10.84.0.0/20", "10.84.16.0/20"]
  public_cidrs  = ["10.84.128.0/20", "10.84.144.0/20"]
}

data "aws_availability_zones" "available" {
  state = "available"
}

resource "aws_vpc" "campaign" {
  count                = local.rds_enabled ? 1 : 0
  cidr_block           = local.vpc_cidr
  enable_dns_support   = true
  enable_dns_hostnames = true
  tags                 = { Name = "launch-campaign-${var.environment}" }
}

resource "aws_subnet" "private" {
  count             = local.rds_enabled ? 2 : 0
  vpc_id            = aws_vpc.campaign[0].id
  cidr_block        = local.private_cidrs[count.index]
  availability_zone = data.aws_availability_zones.available.names[count.index]
  tags              = { Name = "launch-campaign-${var.environment}-private-${count.index}" }
}

resource "aws_subnet" "public" {
  count             = local.rds_enabled ? 2 : 0
  vpc_id            = aws_vpc.campaign[0].id
  cidr_block        = local.public_cidrs[count.index]
  availability_zone = data.aws_availability_zones.available.names[count.index]
  tags              = { Name = "launch-campaign-${var.environment}-public-${count.index}" }
}

resource "aws_internet_gateway" "campaign" {
  count  = local.rds_enabled ? 1 : 0
  vpc_id = aws_vpc.campaign[0].id
}

# One NAT gateway, not per-AZ: an AZ outage degrades Lambda egress, acceptable for this stack.
resource "aws_eip" "nat" {
  count  = local.rds_enabled ? 1 : 0
  domain = "vpc"
}

resource "aws_nat_gateway" "campaign" {
  count         = local.rds_enabled ? 1 : 0
  allocation_id = aws_eip.nat[0].id
  subnet_id     = aws_subnet.public[0].id
  depends_on    = [aws_internet_gateway.campaign]
}

resource "aws_route_table" "public" {
  count  = local.rds_enabled ? 1 : 0
  vpc_id = aws_vpc.campaign[0].id

  route {
    cidr_block = "0.0.0.0/0"
    gateway_id = aws_internet_gateway.campaign[0].id
  }
}

resource "aws_route_table" "private" {
  count  = local.rds_enabled ? 1 : 0
  vpc_id = aws_vpc.campaign[0].id

  route {
    cidr_block     = "0.0.0.0/0"
    nat_gateway_id = aws_nat_gateway.campaign[0].id
  }
}

resource "aws_route_table_association" "public" {
  count          = local.rds_enabled ? 2 : 0
  subnet_id      = aws_subnet.public[count.index].id
  route_table_id = aws_route_table.public[0].id
}

resource "aws_route_table_association" "private" {
  count          = local.rds_enabled ? 2 : 0
  subnet_id      = aws_subnet.private[count.index].id
  route_table_id = aws_route_table.private[0].id
}

resource "aws_security_group" "lambda" {
  count       = local.rds_enabled ? 1 : 0
  name        = "launch-campaign-lambda-${var.environment}"
  description = "Campaign Lambdas: all egress (xAI, X API, AWS APIs via NAT)"
  vpc_id      = aws_vpc.campaign[0].id

  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }
}

# TODO: the description wording predates the bastion. It is immutable, and a plain replace fails
# (the RDS ENI can't be detached while the DB references the SG); fixing it needs name_prefix +
# create_before_destroy so the DB moves to the new SG before the old one is deleted.
resource "aws_security_group" "rds" {
  count       = local.rds_enabled ? 1 : 0
  name        = "launch-campaign-rds-${var.environment}"
  description = "Campaign Postgres: 5432 from the Lambdas and the tunnel endpoint only"
  vpc_id      = aws_vpc.campaign[0].id
}

resource "aws_security_group_rule" "rds_from_lambda" {
  count                    = local.rds_enabled ? 1 : 0
  type                     = "ingress"
  from_port                = 5432
  to_port                  = 5432
  protocol                 = "tcp"
  security_group_id        = aws_security_group.rds[0].id
  source_security_group_id = aws_security_group.lambda[0].id
}

# Operator DB access: an SSM-managed t4g.nano in a private subnet. No public IP, no SSH keys, no
# ingress rules at all; sessions ride the SSM channel (agent dials out through the NAT), and IAM
# is the authorization. Used for the one-time role bootstrap and ad-hoc psql via port forwarding;
# migrations stay a Lambda invoke task. See the README's database section.
data "aws_ssm_parameter" "al2023_arm64" {
  count = local.rds_enabled ? 1 : 0
  name  = "/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-arm64"
}

resource "aws_iam_role" "bastion" {
  count = local.rds_enabled ? 1 : 0
  name  = "launch-campaign-bastion-${var.environment}"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "ec2.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
}

resource "aws_iam_role_policy_attachment" "bastion_ssm" {
  count      = local.rds_enabled ? 1 : 0
  role       = aws_iam_role.bastion[0].name
  policy_arn = "arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore"
}

resource "aws_iam_instance_profile" "bastion" {
  count = local.rds_enabled ? 1 : 0
  name  = "launch-campaign-bastion-${var.environment}"
  role  = aws_iam_role.bastion[0].name
}

resource "aws_security_group" "bastion" {
  count       = local.rds_enabled ? 1 : 0
  name        = "launch-campaign-bastion-${var.environment}"
  description = "DB bastion: no ingress; egress for SSM (via NAT) and Postgres"
  vpc_id      = aws_vpc.campaign[0].id

  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }
}

resource "aws_security_group_rule" "rds_from_bastion" {
  count                    = local.rds_enabled ? 1 : 0
  type                     = "ingress"
  from_port                = 5432
  to_port                  = 5432
  protocol                 = "tcp"
  security_group_id        = aws_security_group.rds[0].id
  source_security_group_id = aws_security_group.bastion[0].id
}

resource "aws_instance" "bastion" {
  count                       = local.rds_enabled ? 1 : 0
  ami                         = data.aws_ssm_parameter.al2023_arm64[0].value
  instance_type               = "t4g.nano"
  subnet_id                   = aws_subnet.private[0].id
  vpc_security_group_ids      = [aws_security_group.bastion[0].id]
  iam_instance_profile        = aws_iam_instance_profile.bastion[0].name
  associate_public_ip_address = false

  metadata_options {
    http_tokens = "required"
  }

  root_block_device {
    encrypted = true
  }

  # AL2023 releases move the SSM parameter often; pin the launched AMI so applies don't churn.
  # Patching is repaving: terraform apply -replace 'aws_instance.bastion[0]'.
  lifecycle {
    ignore_changes = [ami]
  }

  tags = { Name = "launch-campaign-bastion-${var.environment}" }
}

resource "aws_db_subnet_group" "campaign" {
  count      = local.rds_enabled ? 1 : 0
  name       = "launch-campaign-${var.environment}"
  subnet_ids = aws_subnet.private[*].id
}

resource "aws_db_instance" "campaign" {
  count      = local.rds_enabled ? 1 : 0
  identifier = "launch-campaign-${var.environment}"

  engine         = "postgres"
  engine_version = "17"
  instance_class = local.rds_instance_class

  db_name  = "launch_campaign"
  username = "campaign_admin"
  # Rotating RDS-managed master secret; the app never uses it (a static role is created through
  # the tunnel instead, see README), so rotation breaks nothing.
  manage_master_user_password = true

  allocated_storage     = 20
  max_allocated_storage = 100
  storage_type          = "gp3"
  storage_encrypted     = true

  db_subnet_group_name   = aws_db_subnet_group.campaign[0].name
  vpc_security_group_ids = [aws_security_group.rds[0].id]
  publicly_accessible    = false
  # Prod keeps a synchronous standby so a failure or resize is a failover, not an outage.
  multi_az = var.environment == "prod"
  # Prod applies are run by an operator, so an instance change lands then, not in a later window.
  apply_immediately = var.environment == "prod"

  backup_retention_period    = 7
  copy_tags_to_snapshot      = true
  deletion_protection        = var.rds_deletion_protection
  skip_final_snapshot        = false
  final_snapshot_identifier  = "launch-campaign-${var.environment}-final"
  auto_minor_version_upgrade = true
}

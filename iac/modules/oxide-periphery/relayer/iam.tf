data "aws_caller_identity" "current" {}

data "aws_iam_policy_document" "ec2_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["ec2.amazonaws.com"]
    }
  }
}

locals {
  parameter_arn_prefix = "arn:aws:ssm:${var.aws_region}:${data.aws_caller_identity.current.account_id}:parameter"
  publish_health       = { Effect = "Allow", Action = ["cloudwatch:PutMetricData"], Resource = "*", Condition = { StringEquals = { "cloudwatch:namespace" = local.metrics_namespace } } }
}

resource "aws_iam_role" "relayer" {
  name                 = "${local.short}-host"
  assume_role_policy   = data.aws_iam_policy_document.ec2_assume.json
  permissions_boundary = var.permissions_boundary_arn
}
resource "aws_iam_role_policy_attachment" "ssm" {
  role       = aws_iam_role.relayer.name
  policy_arn = "arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore"
}
resource "aws_iam_role_policy" "relayer" {
  name = "${local.name}-runtime"
  role = aws_iam_role.relayer.id
  policy = jsonencode({ Version = "2012-10-17", Statement = [
    { Effect = "Allow", Action = ["ssm:GetParameter"], Resource = compact([
      local.release_parameter_arn,
      var.aztec_node_url_parameter == null ? null : "${local.parameter_arn_prefix}${var.aztec_node_url_parameter}",
    ]) },
    { Effect = "Allow", Action = ["secretsmanager:GetSecretValue"], Resource = [for name in ["l1-rpc-url", "l1-private-key", "prover-node-api-key"] : local.secret_arns[name]] },
    { Effect = "Allow", Action = ["kms:Decrypt"], Resource = [aws_kms_key.secrets.arn, var.shared_secrets_kms_key_arn] },
    { Effect = "Allow", Action = ["ecr:GetAuthorizationToken"], Resource = "*" },
    { Effect = "Allow", Action = ["ecr:BatchGetImage", "ecr:GetDownloadUrlForLayer", "ecr:BatchCheckLayerAvailability"], Resource = var.repository.arn },
    { Effect = "Allow", Action = ["logs:CreateLogStream", "logs:PutLogEvents", "logs:DescribeLogStreams"], Resource = "${trimsuffix(aws_cloudwatch_log_group.relayer.arn, ":*")}:*" },
    local.publish_health,
  ] })
}
resource "aws_iam_instance_profile" "relayer" {
  name = "${local.name}-host"
  role = aws_iam_role.relayer.name
}

resource "aws_iam_role" "prover" {
  count = var.prover == null ? 0 : 1

  name                 = "${local.short}-prover"
  assume_role_policy   = data.aws_iam_policy_document.ec2_assume.json
  permissions_boundary = var.permissions_boundary_arn
}
resource "aws_iam_role_policy_attachment" "prover_ssm" {
  count = var.prover == null ? 0 : 1

  role       = aws_iam_role.prover[0].name
  policy_arn = "arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore"
}
resource "aws_iam_role_policy" "prover" {
  count = var.prover == null ? 0 : 1

  name = "${local.name}-prover-runtime"
  role = aws_iam_role.prover[0].id
  policy = jsonencode({ Version = "2012-10-17", Statement = [
    { Effect = "Allow", Action = ["ssm:GetParameter"], Resource = [local.release_parameter_arn, "${local.parameter_arn_prefix}${local.relayer_address_parameter}"] },
    { Effect = "Allow", Action = ["secretsmanager:GetSecretValue"], Resource = [for name in ["prover-l1-rpc-url", "prover-publisher-key", "prover-node-api-key"] : local.secret_arns[name]] },
    { Effect = "Allow", Action = ["kms:Decrypt"], Resource = [aws_kms_key.secrets.arn, var.shared_secrets_kms_key_arn] },
    { Effect = "Allow", Action = ["logs:CreateLogStream", "logs:PutLogEvents", "logs:DescribeLogStreams"], Resource = "${trimsuffix(aws_cloudwatch_log_group.prover[0].arn, ":*")}:*" },
    local.publish_health,
  ] })
}
resource "aws_iam_instance_profile" "prover" {
  count = var.prover == null ? 0 : 1

  name = "${local.name}-prover"
  role = aws_iam_role.prover[0].name
}

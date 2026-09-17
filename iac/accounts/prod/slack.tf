# Account-owned production alarm delivery. Application roots will publish to these topics in a
# later cutover phase; they do not own the transport or the shared Slack destination.

locals {
  observability_tags = {
    component = "observability"
    env       = "prod"
  }
  regional_alerts_distinct = var.aws_region != "us-east-1"
}

module "regional_alerts" {
  count  = local.regional_alerts_distinct ? 1 : 0
  source = "../../modules/lib/alert-topic"

  name             = "obsidion-prod-alerts-${var.aws_region}"
  display_name     = "Obsidion production alerts (${var.aws_region})"
  allow_rds_events = true
  tags             = local.observability_tags
}

module "us_east_1_alerts" {
  source = "../../modules/lib/alert-topic"
  providers = {
    aws = aws.us_east_1
  }

  name             = "obsidion-prod-alerts-us-east-1"
  display_name     = "Obsidion production alerts (us-east-1)"
  allow_rds_events = true
  tags             = local.observability_tags
}

data "aws_iam_policy_document" "slack_alerts_assume_role" {
  statement {
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["chatbot.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "slack_alerts" {
  name               = "obsidion-prod-slack-alerts"
  assume_role_policy = data.aws_iam_policy_document.slack_alerts_assume_role.json
  tags               = local.observability_tags
}

# This is AWS's notification-only policy template: enough to render CloudWatch alarms and charts,
# with no command or mutation permissions.
data "aws_iam_policy_document" "slack_alerts" {
  statement {
    actions = [
      "cloudwatch:Describe*",
      "cloudwatch:Get*",
      "cloudwatch:List*",
    ]
    resources = ["*"]
  }
}

resource "aws_iam_policy" "slack_alerts" {
  name        = "obsidion-prod-slack-alerts"
  description = "Notification-only CloudWatch access for the production Slack alert channel."
  policy      = data.aws_iam_policy_document.slack_alerts.json
  tags        = local.observability_tags
}

resource "aws_iam_role_policy_attachment" "slack_alerts" {
  role       = aws_iam_role.slack_alerts.name
  policy_arn = aws_iam_policy.slack_alerts.arn
}

resource "aws_chatbot_slack_channel_configuration" "alerts" {
  configuration_name = "obsidion-prod-alerts"
  iam_role_arn       = aws_iam_role.slack_alerts.arn
  slack_team_id      = var.slack_alerts_workspace_id
  slack_channel_id   = var.slack_alerts_channel_id

  guardrail_policy_arns       = [aws_iam_policy.slack_alerts.arn]
  logging_level               = "ERROR"
  user_authorization_required = true
  sns_topic_arns = concat(
    local.regional_alerts_distinct ? [one(module.regional_alerts[*].arn)] : [],
    [module.us_east_1_alerts.arn],
  )

  tags = local.observability_tags
}

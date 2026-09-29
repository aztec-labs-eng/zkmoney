# Review-time plan identity: ci-infra.yml's launch-campaign job assumes this to `terraform plan`
# the root a pull request changed. Read-only and staging-only — prod never plans on a PR, matching
# iac/zkmoney-app (iac/accounts/staging/oidc.tf). Separate from the code-deploy role in oidc.tf:
# that one is assumed by merged code, this one by an unmerged pull request.

locals {
  # Plain "pull_request" is safe as the only subject: forking is off repo- and org-wide. An
  # `environment:` on the job would replace this subject and break the assume.
  ci_plan_enabled = var.environment == "staging"
  ci_plan_subject = "repo:${var.github_repo}:pull_request"
}

resource "aws_iam_role" "ci_plan" {
  count = local.ci_plan_enabled ? 1 : 0
  name  = "launch-campaign-ci-plan-${var.environment}"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Federated = local.ci_oidc_provider_arn }
      Action    = "sts:AssumeRoleWithWebIdentity"
      Condition = {
        StringEquals = {
          "token.actions.githubusercontent.com:aud" = "sts.amazonaws.com"
          "token.actions.githubusercontent.com:sub" = local.ci_plan_subject
        }
      }
    }]
  })
}

# A refresh reads every resource this root manages. Enumerated rather than ReadOnlyAccess, which
# would carry secretsmanager:GetSecretValue — the campaign secret holds the X OAuth credentials
# and this role is assumable from an unmerged pull request.
data "aws_iam_policy_document" "ci_plan" {
  count = local.ci_plan_enabled ? 1 : 0

  # The lock is a sibling key, so the state grant is a prefix: an exact-key resource means plan
  # cannot even acquire it.
  statement {
    sid       = "StateObject"
    actions   = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"]
    resources = ["arn:aws:s3:::obsidion-tfstate-${var.environment}/iac/envs/${var.environment}/launch-campaign/terraform.tfstate*"]
  }

  statement {
    sid       = "StateBucketList"
    actions   = ["s3:ListBucket"]
    resources = ["arn:aws:s3:::obsidion-tfstate-${var.environment}"]
  }

  # The OG and front-end buckets. Prefix-wide so a bucket added to this root does not 403 the
  # plan; both names are derived from the region, which varies.
  statement {
    sid     = "CampaignBucketsRead"
    actions = ["s3:Get*", "s3:List*"]
    resources = [
      "arn:aws:s3:::zkmoney-launch-campaign-*",
      "arn:aws:s3:::zkmoney-launch-campaign-*/*",
    ]
  }

  # Most EC2 network actions have no resource-level ARN support — Resource "*" is the API
  # limitation, not a broadening. Covers the VPC, subnets, security groups, NAT, EIP, route
  # tables and the bastion instance.
  statement {
    sid       = "Ec2Read"
    actions   = ["ec2:Describe*", "ec2:Get*"]
    resources = ["*"]
  }

  # RDS, SQS and API Gateway all take account-wide Describe/List verbs or opaque ids.
  statement {
    sid = "RdsSqsApigatewayRead"
    actions = [
      "rds:Describe*", "rds:ListTagsForResource",
      "sqs:GetQueueAttributes", "sqs:GetQueueUrl", "sqs:ListQueues", "sqs:ListQueueTags",
      "apigateway:GET",
    ]
    resources = ["*"]
  }

  # CloudFront ids, ACM ARNs and the WAF ACL id are all AWS-generated. Describe* covers the
  # KeyValueStore and the viewer-request functions; the ACL and its log config are us-east-1.
  statement {
    sid = "CloudfrontAcmWafRead"
    actions = [
      "cloudfront:Get*", "cloudfront:List*", "cloudfront:Describe*",
      "acm:DescribeCertificate", "acm:ListCertificates", "acm:ListTagsForCertificate",
      "wafv2:Get*", "wafv2:List*", "wafv2:DescribeManagedRuleGroup",
    ]
    resources = ["*"]
  }

  statement {
    sid     = "LambdaRead"
    actions = ["lambda:Get*", "lambda:List*"]
    resources = [
      "arn:aws:lambda:${local.region}:${data.aws_caller_identity.current.account_id}:function:launch-campaign-*",
      "arn:aws:lambda:${local.region}:${data.aws_caller_identity.current.account_id}:event-source-mapping:*",
    ]
  }

  statement {
    sid     = "CampaignSchedulesRead"
    actions = ["scheduler:GetSchedule"]
    resources = [
      "arn:${data.aws_partition.current.partition}:scheduler:${local.region}:${data.aws_caller_identity.current.account_id}:schedule/default/launch-campaign-facts-*",
      "arn:${data.aws_partition.current.partition}:scheduler:${local.region}:${data.aws_caller_identity.current.account_id}:schedule/default/launch-campaign-reminder-sweep-*",
    ]
  }

  # Metadata only. GetSecretValue is deliberately absent: a refresh reads a secret's shape, never
  # its contents, and the values here are the X OAuth credentials and the database password.
  statement {
    sid = "SecretsMetadataRead"
    actions = [
      "secretsmanager:DescribeSecret", "secretsmanager:GetResourcePolicy",
      "secretsmanager:ListSecretVersionIds",
    ]
    resources = ["arn:aws:secretsmanager:${local.region}:${data.aws_caller_identity.current.account_id}:secret:launch-campaign-*"]
  }

  # secretsmanager:ListSecrets and rds:DescribeDBProxies-style enumeration have no resource-level
  # permission support.
  statement {
    sid       = "SecretsList"
    actions   = ["secretsmanager:ListSecrets"]
    resources = ["*"]
  }

  # KMS key ARNs are opaque UUIDs, so per-key scoping needs a policy edit for every key added.
  # Read-only, account-wide.
  statement {
    sid       = "KmsRead"
    actions   = ["kms:Describe*", "kms:Get*", "kms:List*"]
    resources = ["*"]
  }

  # /facts/* is the only prefix this root writes (frontend.tf), so the grant stops there rather
  # than covering the whole environment: the code-deploy role is scoped the same way.
  statement {
    sid       = "SsmFactsRead"
    actions   = ["ssm:GetParameter", "ssm:GetParameters", "ssm:GetParametersByPath", "ssm:ListTagsForResource"]
    resources = ["arn:aws:ssm:${local.region}:${data.aws_caller_identity.current.account_id}:parameter/launch-campaign/${var.environment}/facts/*"]
  }

  # ssm:DescribeParameters has no resource-level permission support.
  statement {
    sid       = "SsmDescribeParameters"
    actions   = ["ssm:DescribeParameters"]
    resources = ["*"]
  }

  # The bastion's AMI lookup reads an AWS-owned public parameter — a namespace with no account id.
  statement {
    sid       = "SsmAwsPublicParameters"
    actions   = ["ssm:GetParameter"]
    resources = ["arn:aws:ssm:${local.region}::parameter/aws/service/*"]
  }

  statement {
    sid = "Route53RecordsRead"
    actions = [
      "route53:GetHostedZone", "route53:ListHostedZones",
      "route53:ListResourceRecordSets", "route53:ListTagsForResource",
    ]
    resources = ["*"]
  }

  # Both ARN forms: AWS is inconsistent about the trailing `:*` across its own logs API surface.
  # us-east-1 holds the CloudFront-scoped WAF log group.
  statement {
    sid     = "LogsRead"
    actions = ["logs:ListTagsForResource"]
    resources = [
      "arn:aws:logs:${local.region}:${data.aws_caller_identity.current.account_id}:log-group:*launch-campaign*",
      "arn:aws:logs:${local.region}:${data.aws_caller_identity.current.account_id}:log-group:*launch-campaign*:*",
      "arn:aws:logs:us-east-1:${data.aws_caller_identity.current.account_id}:log-group:*launch-campaign*",
      "arn:aws:logs:us-east-1:${data.aws_caller_identity.current.account_id}:log-group:*launch-campaign*:*",
    ]
  }

  # logs:DescribeLogGroups has no resource-level permission support.
  statement {
    sid       = "LogsDescribeLogGroups"
    actions   = ["logs:DescribeLogGroups"]
    resources = ["*"]
  }

  statement {
    sid = "ObservabilityRead"
    actions = [
      "cloudwatch:DescribeAlarms", "cloudwatch:GetDashboard", "cloudwatch:ListDashboards", "cloudwatch:ListTagsForResource",
      "sns:GetTopicAttributes", "sns:ListSubscriptionsByTopic", "sns:ListTagsForResource",
    ]
    resources = ["*"]
  }

  # Every identity this root creates is launch-campaign-*, including the og-writer and push users
  # and the bastion's instance profile. No PassRole: plan launches nothing.
  statement {
    sid     = "IamReadOwnIdentities"
    actions = ["iam:Get*", "iam:List*"]
    resources = [
      "arn:aws:iam::${data.aws_caller_identity.current.account_id}:role/launch-campaign-*",
      "arn:aws:iam::${data.aws_caller_identity.current.account_id}:instance-profile/launch-campaign-*",
      "arn:aws:iam::${data.aws_caller_identity.current.account_id}:user/launch-campaign-*",
      "arn:aws:iam::${data.aws_caller_identity.current.account_id}:oidc-provider/token.actions.githubusercontent.com",
    ]
  }

  # The OIDC provider data lookup (oidc.tf) lists before it gets, and ListOpenIDConnectProviders
  # has no resource-level permission support.
  statement {
    sid       = "IamListOidcProviders"
    actions   = ["iam:ListOpenIDConnectProviders"]
    resources = ["*"]
  }
}

resource "aws_iam_role_policy" "ci_plan" {
  count  = local.ci_plan_enabled ? 1 : 0
  name   = "plan-read"
  role   = aws_iam_role.ci_plan[0].id
  policy = data.aws_iam_policy_document.ci_plan[0].json
}

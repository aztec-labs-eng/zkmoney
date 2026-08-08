# ─── OIDC role for CI ────────────────────────────────────────────────────────

data "aws_iam_policy_document" "staging_deploy" {
  statement {
    actions = [
      "ssm:GetParameter",
      "ssm:GetParameters",
      "ssm:GetParametersByPath",
      "ssm:DescribeParameters",
    ]
    resources = ["arn:aws:ssm:${var.aws_region}:*:parameter/obsidion/staging/*"]
  }

  statement {
    actions   = ["kms:Decrypt"]
    resources = ["*"]
    condition {
      test     = "StringEquals"
      variable = "kms:ViaService"
      values   = ["ssm.${var.aws_region}.amazonaws.com"]
    }
  }

  # bootstrap-rds.yml runs rds-bootstrap.sh on the bastion: RDS is private, so the script has to
  # execute inside the VPC and CI can only reach it through SSM. Instance targeting is
  # tag-scoped, and the document ARN needs its own statement because that tag condition would
  # otherwise deny the document too.
  statement {
    sid       = "SsmSendCommandBastion"
    actions   = ["ssm:SendCommand"]
    resources = ["arn:aws:ec2:${var.aws_region}:*:instance/*"]
    condition {
      test     = "StringEquals"
      variable = "ssm:resourceTag/Name"
      values   = ["${local.name_prefix}-bastion"]
    }
  }

  statement {
    sid       = "SsmRunShellScript"
    actions   = ["ssm:SendCommand"]
    resources = ["arn:aws:ssm:${var.aws_region}::document/AWS-RunShellScript"]
  }

  # Neither call supports resource-level permissions. GetCommandInvocation is how the job reads
  # the script's exit status and output; the two Describes are how it finds the bastion and the
  # RDS endpoint without needing terraform state.
  statement {
    sid = "SsmBootstrapDiscovery"
    actions = [
      "ssm:GetCommandInvocation",
      "ec2:DescribeInstances",
      "rds:DescribeDBInstances",
    ]
    resources = ["*"]
  }

  # ECR push for service images. BatchGetImage + GetDownloadUrlForLayer
  # are required for buildx's post-push HEAD verification of pushed
  # manifests (including the attestation manifest emitted by default
  # provenance: mode=max), and for `cache-from=type=gha,scope=...` to
  # read existing layer manifests when the ghactions cache has them.
  # Without them buildx errors out with `403 Forbidden` on
  # `HEAD /v2/<repo>/manifests/<digest>` even after the push itself
  # succeeded.
  statement {
    actions = [
      "ecr:GetAuthorizationToken",
      "ecr:BatchCheckLayerAvailability",
      "ecr:CompleteLayerUpload",
      "ecr:InitiateLayerUpload",
      "ecr:PutImage",
      "ecr:UploadLayerPart",
      "ecr:DescribeRepositories",
      "ecr:DescribeImages",
      "ecr:BatchGetImage",
      "ecr:GetDownloadUrlForLayer",
    ]
    resources = ["*"]
  }

  # ECS deploy: roll service to a new task definition
  statement {
    actions = [
      "ecs:UpdateService",
      "ecs:DescribeServices",
      "ecs:DescribeTaskDefinition",
      "ecs:RegisterTaskDefinition",
      "ecs:ListTasks",
      "ecs:DescribeTasks",
    ]
    resources = ["*"]
  }

  # iam:PassRole for the task execution + per-service task roles when registering task defs
  statement {
    actions   = ["iam:PassRole"]
    resources = ["arn:aws:iam::*:role/${local.name_prefix}-*"]
  }

  # Deploy workflow builds zips and pushes via update-function-code directly;
  # the lambda modules ignore_changes on the zip attrs so applies never
  # regress the code (CI owns code, TF owns structure).
  statement {
    actions = [
      "lambda:UpdateFunctionCode",
      "lambda:GetFunction",
      "lambda:GetFunctionConfiguration",
    ]
    resources = ["arn:aws:lambda:${var.aws_region}:*:function:${local.name_prefix}-*"]
  }
}

data "aws_iam_openid_connect_provider" "github" {
  count = var.oidc_provider_arn == null ? 1 : 0
  url   = "https://token.actions.githubusercontent.com"
}

module "oidc" {
  source = "../../../modules/github-oidc-role"

  env  = local.env
  repo = var.github_repo
  # Trust scoped to the `staging` GitHub environment. Branch eligibility is
  # controlled by the environment's deployment branch policy in repo
  # Settings, Environments, staging (not in IaC).
  allowed_refs         = ["environment:staging"]
  create_oidc_provider = false
  existing_oidc_provider_arn = (
    var.oidc_provider_arn != null
    ? var.oidc_provider_arn
    : data.aws_iam_openid_connect_provider.github[0].arn
  )
  inline_policy_json = data.aws_iam_policy_document.staging_deploy.json
}

# Bucket ARN built from var.address_registry_bucket_name (not
# module.address_registry.bucket_arn) — S3 bucket ARNs are fully
# deterministic from the name we chose, so this needs no cross-root
# reference to app, where the address-registry module actually lives.
data "aws_iam_policy_document" "oidc_address_registry" {
  statement {
    actions = ["s3:PutObject", "s3:GetObject", "s3:ListBucket"]
    resources = [
      "arn:aws:s3:::${var.address_registry_bucket_name}",
      "arn:aws:s3:::${var.address_registry_bucket_name}/*",
    ]
  }

  # CloudFront distribution IDs are AWS-assigned at creation, not ours to
  # name — no deterministic ARN to build here the way the bucket ARN above
  # works, and module.address_registry.distribution_id lives in app, not
  # this root. Same "AWS-assigned opaque ID" exception this codebase already
  # uses for CloudfrontAcm/Wafv2Associate below.
  statement {
    actions   = ["cloudfront:CreateInvalidation"]
    resources = ["*"]
  }
}

resource "aws_iam_role_policy" "oidc_address_registry" {
  name   = "address-registry"
  role   = module.oidc.role_name
  policy = data.aws_iam_policy_document.oidc_address_registry.json
}

# ─── OIDC roles for infra-apply CI (Terraform plan/apply) ──────────────────
# github-actions-staging (module.oidc above) is deploy-only — it cannot touch
# the VPC/RDS/ALB/ECS/etc the app root manages. These two roles are separate
# and additive: github-actions-infra-staging (read-write, apply) and
# github-actions-infra-staging-plan (read-only, plan). Same split as
# iac/envs/prod/core, applied across BOTH staging roots (core + app) from this
# one shared pair of roles/policies — a resource's ARN doesn't care which
# root's *.tf file declared it, so one policy scoped by AWS service family +
# name_prefix covers both roots' resources without needing per-root roles.
#
# Because these roles' own state-object grant must cover both this root's
# tiny state and app's much larger one — plus the pre-existing module.oidc
# deploy role's self-role-read, whose name doesn't match the
# `${local.name_prefix}-*` pattern the rest of this root's module-created
# roles follow.
locals {
  infra_oidc_provider_arn = var.oidc_provider_arn != null ? var.oidc_provider_arn : data.aws_iam_openid_connect_provider.github[0].arn

  # Static role name (module.oidc doesn't set role_name, so it defaults to
  # "github-actions-${env}" = "github-actions-staging"), not module.oidc.role_arn
  # — a static string here keeps these two new roles' own state decoupled from
  # module.oidc (and its address-registry inline policy) for a -target-scoped
  # apply of just these two roles.
  infra_self_role_arns = [
    "arn:aws:iam::${data.aws_caller_identity.current.account_id}:role/github-actions-staging",
    "arn:aws:iam::${data.aws_caller_identity.current.account_id}:role/github-actions-infra-staging",
    "arn:aws:iam::${data.aws_caller_identity.current.account_id}:role/github-actions-infra-staging-plan",
  ]

  # ARN patterns for resources the app root creates whose names are chosen
  # by us (via name_prefix) and therefore known before the resource exists —
  # these are the "easy win" scoping targets. Resources whose AWS-assigned ID
  # isn't ours to pick (CloudFront distribution IDs, ACM cert ARNs, ELB/ECS/
  # RDS's own generated suffix, application-autoscaling's opaque target ID,
  # WAF ACL IDs) fall back to Resource "*" further down, same exception
  # pattern as this root's own Route53/KMS-create statements.
  infra_elb_arns = [
    "arn:aws:elasticloadbalancing:${var.aws_region}:${data.aws_caller_identity.current.account_id}:loadbalancer/app/${local.name_prefix}-*/*",
    "arn:aws:elasticloadbalancing:${var.aws_region}:${data.aws_caller_identity.current.account_id}:targetgroup/${local.name_prefix}-*/*",
    "arn:aws:elasticloadbalancing:${var.aws_region}:${data.aws_caller_identity.current.account_id}:listener/app/${local.name_prefix}-*/*/*",
    "arn:aws:elasticloadbalancing:${var.aws_region}:${data.aws_caller_identity.current.account_id}:listener-rule/app/${local.name_prefix}-*/*/*/*",
  ]
  infra_rds_arns = [
    "arn:aws:rds:${var.aws_region}:${data.aws_caller_identity.current.account_id}:db:${local.name_prefix}-*",
    "arn:aws:rds:${var.aws_region}:${data.aws_caller_identity.current.account_id}:subgrp:${local.name_prefix}-*",
    "arn:aws:rds:${var.aws_region}:${data.aws_caller_identity.current.account_id}:pg:${local.name_prefix}-*",
  ]
  infra_ecs_arns = [
    "arn:aws:ecs:${var.aws_region}:${data.aws_caller_identity.current.account_id}:cluster/${local.name_prefix}-cluster",
    "arn:aws:ecs:${var.aws_region}:${data.aws_caller_identity.current.account_id}:service/${local.name_prefix}-cluster/${local.name_prefix}-*",
    "arn:aws:ecs:${var.aws_region}:${data.aws_caller_identity.current.account_id}:task-definition/${local.name_prefix}-*:*",
  ]
}

# Read-write policy for `terraform apply` (deploy-infra.yml's staging roots'
# `apply` jobs). One statement per AWS service family either staging root's
# modules actually touch — check the `module` blocks in both core/ and app/
# before adding/removing a family.
data "aws_iam_policy_document" "staging_infra" {
  # VPC/subnets/SGs/NAT/IGW/route-tables/ENIs/VPC-endpoints. Most of these
  # actions have no resource-level ARN support — Resource "*" is the AWS API
  # limitation, not a deliberate broadening.
  statement {
    sid       = "Ec2"
    actions   = ["ec2:*"]
    resources = ["*"]
  }

  # ECS service autoscaling (aws_appautoscaling_target/policy in the
  # ecs-service module). The scalable-target ARN's id is AWS-generated, not
  # ours to name, so there's no prefix to scope against.
  statement {
    sid       = "ApplicationAutoscaling"
    actions   = ["application-autoscaling:*"]
    resources = ["*"]
  }

  statement {
    sid       = "Elb"
    actions   = ["elasticloadbalancing:*"]
    resources = local.infra_elb_arns
  }

  # Some ELB/RDS/ECS Describe/List calls don't accept a resource ARN at all
  # (they enumerate the whole account) — a separate read-only, Resource "*"
  # statement for those verbs, kept apart from the scoped mutate statements
  # above/below so a future tightening pass can find them easily.
  statement {
    sid = "ElbRdsEcsDiscover"
    actions = [
      "elasticloadbalancing:Describe*",
      "rds:Describe*",
      "rds:ListTagsForResource",
      "ecs:Describe*",
      "ecs:List*",
    ]
    resources = ["*"]
  }

  statement {
    sid       = "Rds"
    actions   = ["rds:*"]
    resources = local.infra_rds_arns
  }

  statement {
    sid       = "Ecs"
    actions   = ["ecs:*"]
    resources = local.infra_ecs_arns
  }

  # Repo management (create/configure/tag/delete repos) — distinct from the
  # deploy role's push-only scope in staging_deploy above. ARN pattern (not
  # module.ecr.arn/module.ecr_buildcache.arn) so a -target-scoped apply of just
  # these two IAM roles doesn't pull the ecr-repo modules into the plan graph.
  statement {
    sid     = "Ecr"
    actions = ["ecr:*"]
    resources = [
      "arn:aws:ecr:${var.aws_region}:${data.aws_caller_identity.current.account_id}:repository/${local.name_prefix}",
      "arn:aws:ecr:${var.aws_region}:${data.aws_caller_identity.current.account_id}:repository/${local.name_prefix}-buildcache",
    ]
  }

  # API Gateway v2 (aws_apigatewayv2_api/stage/integration/route.paylink) —
  # missing entirely on the first pass. API Gateway's IAM model is verb-based
  # (GET/POST/PUT/DELETE/PATCH map to specific API paths as the ARN resource),
  # and the API's id is AWS-assigned at creation like a CloudFront distribution
  # id — no way to know it ahead of time, so Resource "*" is the same class of
  # exception as CloudfrontAcm below, not a broadening choice.
  statement {
    sid       = "Apigatewayv2"
    actions   = ["apigateway:*"]
    resources = ["*"]
  }

  # WAF ACL ARN's id component is AWS-assigned at creation, same class of
  # exception as CloudfrontAcm below — module.waf_cloudfront lives in app,
  # not this root, and there's no deterministic ARN to build from name_prefix
  # the way Ecr/Rds/Ecs above can.
  statement {
    sid       = "Wafv2"
    actions   = ["wafv2:*"]
    resources = ["*"]
  }

  # WAF association calls (AssociateWebACL) take the associated resource
  # (the CloudFront distribution) as their target, not just the web ACL — its
  # ID is CloudFront-assigned, so this needs its own Resource "*" statement
  # rather than folding into Wafv2 above.
  statement {
    sid       = "Wafv2Associate"
    actions   = ["wafv2:AssociateWebACL", "wafv2:DisassociateWebACL", "wafv2:GetWebACLForResource"]
    resources = ["*"]
  }

  # CloudFront distributions/OACs/cache-and-response-headers policies, and
  # ACM edge certs — both assign opaque IDs at creation, not named by us.
  statement {
    sid       = "CloudfrontAcm"
    actions   = ["cloudfront:*", "acm:*"]
    resources = ["*"]
  }

  # tfstate: both staging roots' own state objects (this root's tiny core
  # state plus app's much larger one) — a shared policy covers both since
  # neither root's ARN pattern depends on which .tf file declared a resource.
  statement {
    sid = "StateObject"
    actions = [
      "s3:GetObject", "s3:PutObject", "s3:DeleteObject",
    ]
    # Wildcard, not the exact key: use_lockfile's S3-native locking (backend.tf)
    # writes a sibling `terraform.tfstate.tflock` object alongside the state
    # file itself — an exact-key resource misses it and plan can't even
    # acquire the lock.
    resources = [
      "arn:aws:s3:::obsidion-tfstate-staging/iac/envs/staging/core/terraform.tfstate*",
      "arn:aws:s3:::obsidion-tfstate-staging/iac/envs/staging/app/terraform.tfstate*",
    ]
  }

  statement {
    sid       = "StateBucketList"
    actions   = ["s3:ListBucket"]
    resources = ["arn:aws:s3:::obsidion-tfstate-staging"]
  }

  # var.address_registry_bucket_name (not module.address_registry.bucket_arn)
  # — S3 bucket ARNs are fully deterministic from the name we chose, so this
  # avoids pulling module.address_registry's own ACM-cert/Route53-zone
  # dependencies into a -target-scoped apply of just the two new IAM roles.
  statement {
    sid       = "AddressRegistryBucket"
    actions   = ["s3:*"]
    resources = ["arn:aws:s3:::${var.address_registry_bucket_name}", "arn:aws:s3:::${var.address_registry_bucket_name}/*"]
  }

  # Records only — staging doesn't own the zone (iac/envs/prod/core does). No
  # resource-level ARN support on these actions, same as core's Route53Zone.
  statement {
    sid = "Route53Records"
    actions = [
      "route53:GetHostedZone",
      "route53:ListHostedZones",
      "route53:ChangeResourceRecordSets",
      "route53:ListResourceRecordSets",
      "route53:GetChange",
      "route53:ListTagsForResource",
      # dnssec.tf's aws_route53_key_signing_key/aws_route53_hosted_zone_dnssec —
      # missed on the first pass despite mirroring core's Route53Zone statement
      # (iac/envs/prod/core/oidc_roles.tf) exactly for this reason.
      "route53:CreateKeySigningKey",
      "route53:DeleteKeySigningKey",
      "route53:ActivateKeySigningKey",
      "route53:DeactivateKeySigningKey",
      "route53:GetDNSSEC",
      "route53:EnableHostedZoneDNSSEC",
      "route53:DisableHostedZoneDNSSEC",
    ]
    resources = ["*"]
  }

  # Paylink Lambdas — Lambda ARNs are deterministic from the function name (no
  # AWS-generated ID component), so an exact ARN built from the name we chose
  # is just as precise as module.paylink_{get,store}.function_arn, without
  # pulling those modules' zip_source_hash(local file) dependency into a
  # -target-scoped apply of just the two new IAM roles.
  statement {
    sid     = "Lambda"
    actions = ["lambda:*"]
    resources = [
      "arn:aws:lambda:${var.aws_region}:${data.aws_caller_identity.current.account_id}:function:${local.name_prefix}-paylink-get",
      "arn:aws:lambda:${var.aws_region}:${data.aws_caller_identity.current.account_id}:function:${local.name_prefix}-paylink-store",
    ]
  }

  # DynamoDB ARNs are likewise deterministic from the table name — same reason
  # to avoid module.paylink_table.arn here.
  statement {
    sid       = "Dynamodb"
    actions   = ["dynamodb:*"]
    resources = ["arn:aws:dynamodb:${var.aws_region}:${data.aws_caller_identity.current.account_id}:table/${local.name_prefix}-paylinks"]
  }

  # DNSSEC KSK (dnssec.tf). CreateKey can't be resource-scoped — no ARN exists
  # for a key that doesn't exist yet — same exception core's KmsManageDnssecKey
  # documents.
  statement {
    sid       = "KmsCreate"
    actions   = ["kms:CreateKey"]
    resources = ["*"]
  }

  # Wildcarded, not enumerated (same fix as KmsRead below and core/oidc's
  # identical statement): apply refreshes state before applying, same as
  # plan, so this needs every read verb refresh calls for, not just the
  # create/update/delete actions this statement is actually for. Resource is
  # already scoped to this one key + its alias, so kms:* here changes
  # nothing about what this role can reach.
  statement {
    sid       = "KmsManageDnssecKey"
    actions   = ["kms:*"]
    resources = [aws_kms_key.dnssec.arn, "arn:aws:kms:us-east-1:${data.aws_caller_identity.current.account_id}:alias/dnssec/*"]
  }

  # kms:ListAliases has no resource-level permission support at all — like
  # ssm:DescribeParameters and logs:DescribeLogGroups, it's a bulk list call
  # over every alias in the account/region, not scoped per alias — so it
  # needs Resource "*" regardless of any ARN pattern, including kms:* above.
  statement {
    sid       = "KmsListAliases"
    actions   = ["kms:ListAliases"]
    resources = ["*"]
  }

  # This root *creates* the parameter shells (app's module.secrets); the
  # deploy role in staging_deploy above only reads them, so don't copy its
  # narrower SSM statement here.
  statement {
    sid = "Ssm"
    actions = [
      "ssm:PutParameter", "ssm:GetParameter", "ssm:GetParameters", "ssm:GetParametersByPath",
      "ssm:DeleteParameter", "ssm:AddTagsToResource",
      "ssm:RemoveTagsFromResource", "ssm:ListTagsForResource",
    ]
    resources = ["arn:aws:ssm:${var.aws_region}:${data.aws_caller_identity.current.account_id}:parameter/obsidion/staging/*"]
  }

  # ssm:DescribeParameters has no resource-level permission support at all —
  # it's a bulk list/filter call over the whole account's parameters, not a
  # per-parameter read — so it must be Resource "*" regardless of any ARN
  # pattern written here. Every module.secrets read (the service-secret
  # module's aws_ssm_parameter data lookups) calls this before GetParameter.
  statement {
    sid       = "SsmDescribeParameters"
    actions   = ["ssm:DescribeParameters"]
    resources = ["*"]
  }

  # Bastion's AMI lookup (data.aws_ssm_parameter.al2023_arm) reads an
  # AWS-owned public parameter, not one of ours — a different ARN namespace
  # (no account id segment) than /obsidion/staging/* above.
  statement {
    sid       = "SsmAwsPublicParameters"
    actions   = ["ssm:GetParameter"]
    resources = ["arn:aws:ssm:${var.aws_region}::parameter/aws/service/*"]
  }

  statement {
    sid     = "Logs"
    actions = ["logs:*"]
    # Both ARN forms: some logs actions (e.g. ListTagsForResource) use the
    # bare log-group ARN, others the log-stream-wildcarded form — AWS is
    # inconsistent about the trailing `:*` across its own logs API surface.
    resources = [
      "arn:aws:logs:${var.aws_region}:${data.aws_caller_identity.current.account_id}:log-group:*${local.name_prefix}*",
      "arn:aws:logs:${var.aws_region}:${data.aws_caller_identity.current.account_id}:log-group:*${local.name_prefix}*:*",
    ]
  }

  # logs:DescribeLogGroups has no resource-level permission support — like
  # ssm:DescribeParameters, it's a bulk list call over the whole account, not
  # scoped per log group — so it needs its own Resource "*" statement.
  statement {
    sid       = "LogsDescribeLogGroups"
    actions   = ["logs:DescribeLogGroups"]
    resources = ["*"]
  }

  # email-registry-jwk-cron (eventbridge-cron-task module uses
  # aws_scheduler_schedule — EventBridge Scheduler, NOT classic EventBridge
  # rules, so this is `scheduler:*`, not `events:*`). ARN built from the
  # schedule name (module sets no group_name, so it lands in the "default"
  # group) rather than module.email_registry_jwk_cron.schedule_arn — that
  # module transitively needs module.core (VPC/ECS/ACM cert chain), which a
  # -target-scoped apply of just the two new IAM roles shouldn't have to
  # resolve.
  statement {
    sid     = "Scheduler"
    actions = ["scheduler:*"]
    resources = [
      "arn:aws:scheduler:${var.aws_region}:${data.aws_caller_identity.current.account_id}:schedule/default/${local.name_prefix}-email-registry-jwk-cron",
    ]
  }

  # Roles/inline-policies either root's modules create (ECS task + execution
  # roles, Lambda exec roles, bastion role) all follow `${name_prefix}-*`.
  # PassRole on the same set — Terraform needs it when registering task defs
  # / functions that reference these roles. Also covers the bastion's
  # instance-profile — a distinct ARN path (instance-profile/, not role/)
  # under the same name.
  statement {
    sid     = "IamManageOwnRoles"
    actions = ["iam:*"]
    resources = [
      "arn:aws:iam::${data.aws_caller_identity.current.account_id}:role/${local.name_prefix}-*",
      "arn:aws:iam::${data.aws_caller_identity.current.account_id}:instance-profile/${local.name_prefix}-*",
    ]
  }

  statement {
    sid       = "IamPassRole"
    actions   = ["iam:PassRole"]
    resources = ["arn:aws:iam::${data.aws_caller_identity.current.account_id}:role/${local.name_prefix}-*"]
  }

  # This root never creates the OIDC provider (create_oidc_provider = false
  # everywhere) — List/Get only, needed to resolve it by URL. No ARN support.
  statement {
    sid       = "OidcProviderLookup"
    actions   = ["iam:ListOpenIDConnectProviders", "iam:GetOpenIDConnectProvider"]
    resources = ["*"]
  }

  # See the header comment above local.infra_self_role_arns for why this
  # covers three roles, not two.
  statement {
    sid       = "SelfRoleRead"
    actions   = ["iam:Get*", "iam:List*"]
    resources = local.infra_self_role_arns
  }
}

# Read-only counterpart for `terraform plan` (ci-infra.yml's plan-staging-*
# jobs). Same resource scoping as staging_infra above; action sets
# stripped to Get/List/Describe (plus the two state-lock Put/Delete Terraform
# itself needs even to plan — see core's identical note on its plan role).
data "aws_iam_policy_document" "staging_infra_read" {
  statement {
    sid       = "Ec2Read"
    actions   = ["ec2:Describe*", "ec2:Get*", "ec2:List*"]
    resources = ["*"]
  }

  statement {
    sid       = "ApplicationAutoscalingRead"
    actions   = ["application-autoscaling:Describe*", "application-autoscaling:List*"]
    resources = ["*"]
  }

  statement {
    sid = "ElbRdsEcsWafRead"
    actions = [
      "elasticloadbalancing:Describe*",
      "rds:Describe*", "rds:ListTagsForResource",
      "ecs:Describe*", "ecs:List*",
      "wafv2:Get*", "wafv2:List*",
    ]
    resources = ["*"]
  }

  statement {
    sid     = "EcrRead"
    actions = ["ecr:Describe*", "ecr:Get*", "ecr:List*"]
    resources = [
      "arn:aws:ecr:${var.aws_region}:${data.aws_caller_identity.current.account_id}:repository/${local.name_prefix}",
      "arn:aws:ecr:${var.aws_region}:${data.aws_caller_identity.current.account_id}:repository/${local.name_prefix}-buildcache",
    ]
  }

  # See Apigatewayv2 above — same "no resource-level support, AWS-assigned id"
  # exception as CloudfrontAcmRead below.
  statement {
    sid       = "Apigatewayv2Read"
    actions   = ["apigateway:GET"]
    resources = ["*"]
  }

  statement {
    sid       = "CloudfrontAcmRead"
    actions   = ["cloudfront:Get*", "cloudfront:List*", "acm:Describe*", "acm:List*", "acm:GetCertificate"]
    resources = ["*"]
  }

  statement {
    sid = "StateObject"
    actions = [
      "s3:GetObject", "s3:PutObject", "s3:DeleteObject",
    ]
    # Wildcard, not the exact key: use_lockfile's S3-native locking (backend.tf)
    # writes a sibling `terraform.tfstate.tflock` object alongside the state
    # file itself — an exact-key resource misses it and plan can't even
    # acquire the lock.
    resources = [
      "arn:aws:s3:::obsidion-tfstate-staging/iac/envs/staging/core/terraform.tfstate*",
      "arn:aws:s3:::obsidion-tfstate-staging/iac/envs/staging/app/terraform.tfstate*",
    ]
  }

  statement {
    sid       = "StateBucketList"
    actions   = ["s3:ListBucket"]
    resources = ["arn:aws:s3:::obsidion-tfstate-staging"]
  }

  statement {
    sid       = "AddressRegistryBucketRead"
    actions   = ["s3:Get*", "s3:List*"]
    resources = ["arn:aws:s3:::${var.address_registry_bucket_name}", "arn:aws:s3:::${var.address_registry_bucket_name}/*"]
  }

  statement {
    sid = "Route53RecordsRead"
    actions = [
      "route53:GetHostedZone", "route53:ListHostedZones",
      "route53:ListResourceRecordSets", "route53:ListTagsForResource",
      "route53:GetDNSSEC",
    ]
    resources = ["*"]
  }

  statement {
    sid     = "LambdaRead"
    actions = ["lambda:Get*", "lambda:List*"]
    resources = [
      "arn:aws:lambda:${var.aws_region}:${data.aws_caller_identity.current.account_id}:function:${local.name_prefix}-paylink-get",
      "arn:aws:lambda:${var.aws_region}:${data.aws_caller_identity.current.account_id}:function:${local.name_prefix}-paylink-store",
    ]
  }

  statement {
    sid       = "DynamodbRead"
    actions   = ["dynamodb:Describe*", "dynamodb:List*"]
    resources = ["arn:aws:dynamodb:${var.aws_region}:${data.aws_caller_identity.current.account_id}:table/${local.name_prefix}-paylinks"]
  }

  statement {
    sid       = "KmsRead"
    actions   = ["kms:Describe*", "kms:Get*", "kms:List*"]
    resources = [aws_kms_key.dnssec.arn, "arn:aws:kms:us-east-1:${data.aws_caller_identity.current.account_id}:alias/dnssec/*"]
  }

  # See KmsListAliases above — no resource-level permission support.
  statement {
    sid       = "KmsListAliases"
    actions   = ["kms:ListAliases"]
    resources = ["*"]
  }

  statement {
    sid = "SsmRead"
    actions = [
      "ssm:GetParameter", "ssm:GetParameters", "ssm:GetParametersByPath",
      "ssm:ListTagsForResource",
    ]
    resources = ["arn:aws:ssm:${var.aws_region}:${data.aws_caller_identity.current.account_id}:parameter/obsidion/staging/*"]
  }

  # See SsmDescribeParameters above — no resource-level permission support.
  statement {
    sid       = "SsmDescribeParameters"
    actions   = ["ssm:DescribeParameters"]
    resources = ["*"]
  }

  # Bastion's AMI lookup (data.aws_ssm_parameter.al2023_arm) reads an
  # AWS-owned public parameter, not one of ours — a different ARN namespace
  # (no account id segment) than /obsidion/staging/* above.
  statement {
    sid       = "SsmAwsPublicParameters"
    actions   = ["ssm:GetParameter"]
    resources = ["arn:aws:ssm:${var.aws_region}::parameter/aws/service/*"]
  }

  statement {
    sid     = "LogsRead"
    actions = ["logs:ListTagsForResource"]
    # Both ARN forms: some logs actions (e.g. ListTagsForResource) use the
    # bare log-group ARN, others the log-stream-wildcarded form — AWS is
    # inconsistent about the trailing `:*` across its own logs API surface.
    resources = [
      "arn:aws:logs:${var.aws_region}:${data.aws_caller_identity.current.account_id}:log-group:*${local.name_prefix}*",
      "arn:aws:logs:${var.aws_region}:${data.aws_caller_identity.current.account_id}:log-group:*${local.name_prefix}*:*",
    ]
  }

  # See LogsDescribeLogGroups above — no resource-level permission support.
  statement {
    sid       = "LogsDescribeLogGroups"
    actions   = ["logs:DescribeLogGroups"]
    resources = ["*"]
  }

  statement {
    sid       = "SchedulerRead"
    actions   = ["scheduler:GetSchedule", "scheduler:ListTagsForResource"]
    resources = ["arn:aws:scheduler:${var.aws_region}:${data.aws_caller_identity.current.account_id}:schedule/default/${local.name_prefix}-email-registry-jwk-cron"]
  }

  # Read counterpart of IamManageOwnRoles/IamPassRole above (staging_infra) —
  # every role either root's modules create (ECS task/execution, Lambda exec,
  # bastion, scheduler) gets refreshed on every plan regardless of which role
  # is running, same reasoning as SelfRoleRead below but for roles other than
  # this root's own three CI roles. No PassRole: plan never registers or
  # launches anything, so it never needs to grant that action to proceed.
  statement {
    sid     = "IamReadOwnRoles"
    actions = ["iam:Get*", "iam:List*"]
    resources = [
      "arn:aws:iam::${data.aws_caller_identity.current.account_id}:role/${local.name_prefix}-*",
      "arn:aws:iam::${data.aws_caller_identity.current.account_id}:instance-profile/${local.name_prefix}-*",
    ]
  }

  statement {
    sid       = "OidcProviderLookup"
    actions   = ["iam:ListOpenIDConnectProviders", "iam:GetOpenIDConnectProvider"]
    resources = ["*"]
  }

  statement {
    sid       = "SelfRoleRead"
    actions   = ["iam:Get*", "iam:List*"]
    resources = local.infra_self_role_arns
  }
}

module "oidc_infra" {
  source = "../../../modules/github-oidc-role"

  env       = local.env
  role_name = "github-actions-infra-staging"
  repo      = var.github_repo

  allowed_refs = ["environment:staging"]

  create_oidc_provider       = false
  existing_oidc_provider_arn = local.infra_oidc_provider_arn

  inline_policy_json = data.aws_iam_policy_document.staging_infra.json

  tags = { githubRepo = var.github_repo }
}

module "oidc_infra_plan" {
  source = "../../../modules/github-oidc-role"

  env       = local.env
  role_name = "github-actions-infra-staging-plan"
  repo      = var.github_repo

  # No fork-contributor scenario to design around yet (unlike core's labeled
  # pull_request_target path) — plain "pull_request" is the only subject.
  allowed_refs = ["pull_request"]

  create_oidc_provider       = false
  existing_oidc_provider_arn = local.infra_oidc_provider_arn

  inline_policy_json = data.aws_iam_policy_document.staging_infra_read.json

  tags = { githubRepo = var.github_repo }
}

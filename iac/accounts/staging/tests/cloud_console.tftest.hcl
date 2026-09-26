# cloud-console.tf: nothing exists by default; when enabled, trust subjects, backend and every policy statement
# have the intended scope. Mocked providers, plan only: an apply run would have to destroy the root's
# prevent_destroy zones at teardown. The vpc, zone and host values are fixtures, not inventory.

mock_provider "aws" {
  mock_data "aws_caller_identity" {
    defaults = { account_id = "482881544723" }
  }
  mock_data "aws_iam_policy_document" {
    defaults = { json = "{\"Version\":\"2012-10-17\",\"Statement\":[]}" }
  }
  mock_data "aws_iam_openid_connect_provider" {
    defaults = { arn = "arn:aws:iam::482881544723:oidc-provider/token.actions.githubusercontent.com" }
  }
}

mock_provider "aws" {
  alias = "us_east_1"
  mock_data "aws_caller_identity" {
    defaults = { account_id = "482881544723" }
  }
}

run "disabled_by_default" {
  command = plan

  assert {
    condition = alltrue([
      length(aws_kms_key.cloud_console_state) == 0,
      length(aws_s3_bucket.cloud_console_state) == 0,
      length(aws_iam_policy.cloud_console_workload_boundary) == 0,
      length(aws_iam_policy.cloud_console) == 0,
      length(module.cloud_console_role) == 0,
      length(aws_iam_role_policy_attachment.cloud_console) == 0,
    ])
    error_message = "With cloud_console = null the root must create no console resources."
  }

  assert {
    condition     = output.cloud_console == null
    error_message = "The handoff output must be null while disabled."
  }
}

# After the account owner's bootstrap has recorded the distribution and scalable target.
run "enabled" {
  command = plan

  variables {
    cloud_console = {
      vpc_id          = "vpc-0123456789abcdef0"
      route53_zone_id = "Z0FIXTURE"
      host            = "console.fixture.invalid"
      reader_role_arns = [
        "arn:aws:iam::482881544723:role/obsidion-staging-cloud-console-reader",
        "arn:aws:iam::478111025638:role/obsidion-prod-cloud-console-reader",
      ]
      distribution_id     = "E0FIXTURE0DIST"
      scalable_target_arn = "arn:aws:application-autoscaling:eu-west-2:482881544723:scalable-target/0fixture0target"
    }
  }

  # Trust: exact subjects for the verified immutable prefix, one per role.
  assert {
    condition = { for name, role in output.cloud_console.roles : name => role.subjects } == {
      plan    = ["repo:aztec-labs-eng@278675722/cloud-console@1385837775:pull_request"]
      deploy  = ["repo:aztec-labs-eng@278675722/cloud-console@1385837775:environment:cloud-console"]
      publish = ["repo:aztec-labs-eng@278675722/cloud-console@1385837775:environment:cloud-console-publish"]
    }
    error_message = "Each role must trust exactly one cloud-console subject."
  }

  assert {
    condition = [for r in ["plan", "deploy", "publish"] : module.cloud_console_role[r].role_name] == [
      "github-actions-cloud-console-plan", "github-actions-cloud-console-deploy", "github-actions-cloud-console-publish",
    ]
    error_message = "Role names must stay outside the cloud-console-* namespace the deploy role manages."
  }

  assert {
    condition = toset(keys(aws_iam_role_policy_attachment.cloud_console)) == toset([
      "plan/read", "plan/state_read",
      "deploy/read", "deploy/state_write", "deploy/deploy_runtime", "deploy/deploy_network", "deploy/deploy_guardrails",
      "publish/publish",
    ])
    error_message = "Plan gets reads and state read; deploy gets reads, state write and the three deploy policies; publish gets only publish."
  }

  # The scope checks below read Resource and Action, so no statement may use the inverted forms.
  assert {
    condition = alltrue(flatten([
      for doc in concat([for p in aws_iam_policy.cloud_console : p.policy], [aws_iam_policy.cloud_console_workload_boundary[0].policy]) : [
        for s in jsondecode(doc).Statement : length(setintersection(keys(s), ["NotAction", "NotResource", "NotPrincipal"])) == 0
      ]
    ]))
    error_message = "cloud-console policies must not use NotAction, NotResource or NotPrincipal."
  }

  # jsonencode output has no whitespace outside strings, so its length is IAM's policy size.
  assert {
    condition = alltrue([
      for doc in concat([for p in aws_iam_policy.cloud_console : p.policy], [aws_iam_policy.cloud_console_workload_boundary[0].policy]) :
      length(doc) <= 6144
    ])
    error_message = "Each managed policy must fit IAM's 6,144-character limit."
  }

  # Backend.
  assert {
    condition = { for k, v in output.cloud_console.backend : k => v if k != "kms_key_id" } == {
      bucket       = "cloud-console-tfstate-482881544723"
      key          = "infra/console/terraform.tfstate"
      region       = "eu-west-2"
      use_lockfile = true
      encrypt      = true
    }
    error_message = "Backend handoff must name the dedicated bucket, key, region and KMS key with S3 locking."
  }

  assert {
    condition = alltrue([
      aws_s3_bucket_versioning.cloud_console_state[0].versioning_configuration[0].status == "Enabled",
      one(one(aws_s3_bucket_server_side_encryption_configuration.cloud_console_state[0].rule).apply_server_side_encryption_by_default).sse_algorithm == "aws:kms",
      aws_s3_bucket_public_access_block.cloud_console_state[0].block_public_acls,
      aws_s3_bucket_public_access_block.cloud_console_state[0].block_public_policy,
      aws_s3_bucket_public_access_block.cloud_console_state[0].ignore_public_acls,
      aws_s3_bucket_public_access_block.cloud_console_state[0].restrict_public_buckets,
      aws_kms_key.cloud_console_state[0].enable_key_rotation,
      aws_kms_alias.cloud_console_state[0].name == "alias/cloud-console-tfstate",
    ])
    error_message = "State bucket must be versioned, SSE-KMS with its own rotating key, and not public."
  }

  assert {
    condition = jsondecode(aws_s3_bucket_policy.cloud_console_state[0].policy).Statement == [{
      Sid       = "DenyInsecureTransport"
      Effect    = "Deny"
      Principal = "*"
      Action    = "s3:*"
      Resource  = ["arn:aws:s3:::cloud-console-tfstate-482881544723", "arn:aws:s3:::cloud-console-tfstate-482881544723/*"]
      Condition = { Bool = { "aws:SecureTransport" = "false" } }
    }]
    error_message = "State bucket policy must deny non-TLS access."
  }

  # State access.
  assert {
    condition = jsondecode(aws_iam_policy.cloud_console["state_read"].policy).Statement == [
      { Sid = "StateBucketList", Effect = "Allow", Action = "s3:ListBucket", Resource = "arn:aws:s3:::cloud-console-tfstate-482881544723" },
      { Sid = "StateObjectRead", Effect = "Allow", Action = "s3:GetObject", Resource = "arn:aws:s3:::cloud-console-tfstate-482881544723/infra/console/terraform.tfstate" },
      {
        Sid      = "StateDecrypt"
        Effect   = "Allow"
        Action   = "kms:Decrypt"
        Resource = "arn:aws:kms:eu-west-2:482881544723:key/*"
        Condition = {
          "ForAnyValue:StringEquals" = { "kms:ResourceAliases" = "alias/cloud-console-tfstate" }
          StringEquals               = { "kms:ViaService" = "s3.eu-west-2.amazonaws.com" }
        }
      },
    ]
    error_message = "The plan role may only list the bucket, read the state object and decrypt it: no lock or state writes."
  }

  assert {
    condition = [
      for s in jsondecode(aws_iam_policy.cloud_console["state_write"].policy).Statement : [s.Action, s.Resource]
      if contains(["StateObject", "LockObject"], s.Sid)
      ] == [
      [["s3:GetObject", "s3:PutObject"], "arn:aws:s3:::cloud-console-tfstate-482881544723/infra/console/terraform.tfstate"],
      [["s3:GetObject", "s3:PutObject", "s3:DeleteObject"], "arn:aws:s3:::cloud-console-tfstate-482881544723/infra/console/terraform.tfstate.tflock"],
    ]
    error_message = "The deploy role may write the state object and its lock file, and delete only the lock file."
  }

  # Plan-role reads are read-only.
  assert {
    condition = alltrue(flatten([
      for s in jsondecode(aws_iam_policy.cloud_console["read"].policy).Statement : [
        for a in flatten([s.Action]) : s.Effect == "Allow" && can(regex("^[a-z0-9-]+:(Describe|List|Get)", a))
      ]
    ]))
    error_message = "The read policy may contain only Describe, List and Get actions."
  }

  # Distribution configs hold origin custom header values, and describing EC2 broadly exposes other
  # projects' configuration, so neither is granted account-wide.
  assert {
    condition = !anytrue(flatten([
      for s in jsondecode(aws_iam_policy.cloud_console["read"].policy).Statement : [
        for a in flatten([s.Action]) : startswith(a, "cloudfront:") || a == "ec2:Describe*" || a == "ec2:Get*"
      ] if contains(flatten([s.Resource]), "*")
    ]))
    error_message = "The read policy must not grant CloudFront reads or EC2 wildcards on every resource."
  }

  assert {
    condition = toset([
      for a in flatten([for s in jsondecode(aws_iam_policy.cloud_console["read"].policy).Statement : s.Action]) : a
      if startswith(a, "ec2:")
      ]) == toset([
      "ec2:DescribeSecurityGroups", "ec2:DescribeSecurityGroupRules", "ec2:DescribeNetworkInterfaces",
      "ec2:DescribeVpcs", "ec2:DescribeSubnets", "ec2:DescribeManagedPrefixLists", "ec2:GetManagedPrefixListEntries",
      "ec2:DescribeAccountAttributes", "ec2:DescribeAddresses", "ec2:DescribeInternetGateways",
    ])
    error_message = "EC2 reads are an explicit list: the console root's own lookups plus those Elastic Load Balancing makes as the caller."
  }

  # A tag the deploy role can set proves nothing, so distribution and scalable target access is by the
  # recorded id and ARN alone.
  assert {
    condition = {
      for s in jsondecode(aws_iam_policy.cloud_console["read"].policy).Statement : s.Sid => [s.Action, s.Resource, try(s.Condition, null)]
      if contains(["ReadConsoleDistribution", "ReadConsoleScalingTags"], s.Sid)
      } == {
      ReadConsoleDistribution = [
        ["cloudfront:GetDistribution", "cloudfront:GetDistributionConfig", "cloudfront:ListTagsForResource"],
        "arn:aws:cloudfront::482881544723:distribution/E0FIXTURE0DIST",
        null,
      ]
      ReadConsoleScalingTags = [
        "application-autoscaling:ListTagsForResource",
        "arn:aws:application-autoscaling:eu-west-2:482881544723:scalable-target/0fixture0target",
        null,
      ]
    }
    error_message = "Distribution and scalable target reads must name only the recorded distribution and target."
  }

  assert {
    condition = alltrue(flatten([
      for s in flatten([for p in aws_iam_policy.cloud_console : jsondecode(p.policy).Statement]) : [
        for a in flatten([s.Action]) : contains([
          "arn:aws:cloudfront::482881544723:distribution/E0FIXTURE0DIST",
          "arn:aws:application-autoscaling:eu-west-2:482881544723:scalable-target/0fixture0target",
        ], s.Resource) if s.Effect == "Allow" && (startswith(a, "cloudfront:") || startswith(a, "application-autoscaling:")) && a != "application-autoscaling:Describe*"
      ]
    ]))
    error_message = "Every CloudFront and Application Auto Scaling grant except Describe* must be on the recorded distribution or scalable target; the console roles create neither."
  }

  # Deploy: the only statements without a cloud-console resource name are the VPC, the zone, tag- or
  # create-action-conditioned EC2 grants, security group rule resources, and the recorded distribution
  # and scalable target.
  assert {
    condition = toset([
      for s in flatten([for k in ["deploy_runtime", "deploy_network", "deploy_guardrails"] : jsondecode(aws_iam_policy.cloud_console[k].policy).Statement]) : s.Sid
      if s.Effect == "Allow" && !alltrue([for r in flatten([s.Resource]) : strcontains(r, "cloud-console")])
      ]) == toset([
      "CreateSecurityGroupInConsoleVpc", "CreateTaggedSecurityGroup", "TagSecurityGroupOnCreate",
      "ManageConsoleSecurityGroups", "ConsoleSecurityGroupRules", "TagSecurityGroupRuleOnCreate",
      "ManageConsoleSecurityGroupRuleTags",
      "ManageConsoleScaling", "ManageConsoleDistribution", "ConsoleHostRecord",
    ])
    error_message = "A new deploy statement outside cloud-console resource names needs review here."
  }

  assert {
    condition = alltrue([
      for s in flatten([for k in ["deploy_runtime", "deploy_network", "deploy_guardrails"] : jsondecode(aws_iam_policy.cloud_console[k].policy).Statement]) :
      try(s.Condition.StringEquals["aws:RequestTag/project"], s.Condition.StringEquals["aws:ResourceTag/project"], s.Condition.StringEquals["ec2:CreateAction"], "") != ""
      if !contains(["CreateSecurityGroupInConsoleVpc", "ConsoleSecurityGroupRules", "ConsoleHostRecord", "ManageConsoleScaling", "ManageConsoleDistribution"], s.Sid) && s.Effect == "Allow" && !alltrue([for r in flatten([s.Resource]) : strcontains(r, "cloud-console")])
    ])
    error_message = "Statements on opaque ARNs must be conditioned on the project tag or the creating action."
  }

  # A request tag alone does not scope an action that also updates existing resources: the caller could
  # relabel another project's resource. Only create-only actions may rely on it.
  assert {
    condition = alltrue([
      for s in flatten([for k in ["deploy_runtime", "deploy_network", "deploy_guardrails"] : jsondecode(aws_iam_policy.cloud_console[k].policy).Statement]) :
      try(s.Condition.Null["aws:ResourceTag/project"], "") == "true"
      if s.Effect == "Allow" && try(s.Condition.StringEquals["aws:RequestTag/project"], "") != "" && length(setsubtract(flatten([s.Action]), ["ec2:CreateSecurityGroup"])) > 0
    ])
    error_message = "A request-tag-scoped statement with update-capable actions must also require that the resource has no project tag."
  }

  assert {
    condition     = !contains(flatten([for s in flatten([for k in ["deploy_runtime", "deploy_network", "deploy_guardrails"] : jsondecode(aws_iam_policy.cloud_console[k].policy).Statement]) : s.Action if s.Effect == "Allow"]), "ecs:DeregisterTaskDefinition")
    error_message = "DeregisterTaskDefinition has no resource type; infra/console must use skip_destroy instead."
  }

  assert {
    condition = [
      for s in flatten([for k in ["deploy_runtime", "deploy_network", "deploy_guardrails"] : jsondecode(aws_iam_policy.cloud_console[k].policy).Statement]) : s.Resource
      if s.Sid == "CreateSecurityGroupInConsoleVpc"
    ] == ["arn:aws:ec2:eu-west-2:482881544723:vpc/vpc-0123456789abcdef0"]
    error_message = "Security groups may be created only in the given VPC."
  }

  assert {
    condition = [
      for s in flatten([for k in ["deploy_runtime", "deploy_network", "deploy_guardrails"] : jsondecode(aws_iam_policy.cloud_console[k].policy).Statement]) : s.Condition
      if s.Sid == "ConsoleHostRecord"
      ] == [{
        "ForAllValues:StringEquals" = {
          "route53:ChangeResourceRecordSetsNormalizedRecordNames" = ["console.fixture.invalid"]
          "route53:ChangeResourceRecordSetsRecordTypes"           = ["A", "AAAA"]
        }
        Null = {
          "route53:ChangeResourceRecordSetsNormalizedRecordNames" = "false"
          "route53:ChangeResourceRecordSetsRecordTypes"           = "false"
        }
    }]
    error_message = "Route 53 changes must be limited to A/AAAA records of the console host, with both keys present."
  }

  assert {
    condition = [
      for s in flatten([for k in ["deploy_runtime", "deploy_network", "deploy_guardrails"] : jsondecode(aws_iam_policy.cloud_console[k].policy).Statement]) : s.Condition
      if s.Sid == "ManageBoundedConsoleRoles"
    ] == [{ StringEquals = { "iam:PermissionsBoundary" = "arn:aws:iam::482881544723:policy/github-actions-cloud-console-workload-boundary" } }]
    error_message = "Console roles may be created, changed or deleted only when they carry the workload boundary."
  }

  assert {
    condition = [
      for s in flatten([for k in ["deploy_runtime", "deploy_network", "deploy_guardrails"] : jsondecode(aws_iam_policy.cloud_console[k].policy).Statement]) : s.Action
      if s.Effect == "Allow" && anytrue([for a in flatten([s.Action]) : startswith(a, "iam:") && a != "iam:PassRole"]) && try(s.Condition.StringEquals["iam:PermissionsBoundary"], "") == ""
    ] == [["iam:TagRole", "iam:UntagRole"]]
    error_message = "Only TagRole and UntagRole, which lack the iam:PermissionsBoundary key, may skip the boundary condition."
  }

  assert {
    condition = [
      for s in jsondecode(aws_iam_policy.cloud_console["deploy_guardrails"].policy).Statement : [s.Action, s.Resource]
      if s.Sid == "DenyAssumeConsoleRoles"
    ] == [["sts:AssumeRole", "arn:aws:iam::482881544723:role/cloud-console-*"]]
    error_message = "The deploy role must be denied assuming console roles, whatever their trust policy says."
  }

  assert {
    condition     = aws_iam_policy.cloud_console_workload_boundary[0].name == "github-actions-cloud-console-workload-boundary" && aws_iam_policy.cloud_console_workload_boundary[0].path == "/"
    error_message = "The boundary ARN in the deploy policy is built from this name and the default path."
  }

  assert {
    condition = [
      for s in flatten([for k in ["deploy_runtime", "deploy_network", "deploy_guardrails"] : jsondecode(aws_iam_policy.cloud_console[k].policy).Statement]) : [s.Resource, s.Condition]
      if s.Sid == "PassConsoleRolesToEcs"
    ] == [["arn:aws:iam::482881544723:role/cloud-console-*", { StringEquals = { "iam:PassedToService" = "ecs-tasks.amazonaws.com" } }]]
    error_message = "The deploy role may pass only cloud-console roles, and only to ECS tasks."
  }

  assert {
    condition = [
      for s in flatten([for k in ["deploy_runtime", "deploy_network", "deploy_guardrails"] : jsondecode(aws_iam_policy.cloud_console[k].policy).Statement]) : [s.Action, s.Resource]
      if s.Sid == "CentralConfigVersions"
      ] == [[["ssm:GetParameter", "ssm:GetParameters"], [
        "arn:aws:ssm:eu-west-2:482881544723:parameter/cloud-console/GOOGLE_CLIENT_ID",
        "arn:aws:ssm:eu-west-2:482881544723:parameter/cloud-console/GOOGLE_CLIENT_SECRET",
        "arn:aws:ssm:eu-west-2:482881544723:parameter/cloud-console/SESSION_KEYS",
        "arn:aws:ssm:eu-west-2:482881544723:parameter/cloud-console/CURSOR_KEY",
        "arn:aws:ssm:eu-west-2:482881544723:parameter/cloud-console/ENVIRONMENTS",
        "arn:aws:ssm:eu-west-2:482881544723:parameter/cloud-console/GOOGLE_CLIENT_ID:*",
        "arn:aws:ssm:eu-west-2:482881544723:parameter/cloud-console/GOOGLE_CLIENT_SECRET:*",
        "arn:aws:ssm:eu-west-2:482881544723:parameter/cloud-console/SESSION_KEYS:*",
        "arn:aws:ssm:eu-west-2:482881544723:parameter/cloud-console/CURSOR_KEY:*",
        "arn:aws:ssm:eu-west-2:482881544723:parameter/cloud-console/ENVIRONMENTS:*",
    ]]]
    error_message = "The deploy role reads only the five central parameters, by name or name:version."
  }

  assert {
    condition = !anytrue([
      for s in flatten([for k in ["deploy_runtime", "deploy_network", "deploy_guardrails"] : jsondecode(aws_iam_policy.cloud_console[k].policy).Statement]) :
      s.Effect == "Allow" && anytrue([for a in flatten([s.Action]) : startswith(a, "kms:")])
    ])
    error_message = "The deploy policies grant no KMS action; the state key comes from state_write only."
  }

  # Publish: ECR only.
  assert {
    condition = alltrue(flatten([
      for s in jsondecode(aws_iam_policy.cloud_console["publish"].policy).Statement : [
        for a in flatten([s.Action]) : startswith(a, "ecr:")
      ]
    ]))
    error_message = "The publish role may use only ECR actions."
  }

  # Denies in the deploy policy and the boundary.
  assert {
    condition = alltrue([
      for doc in [aws_iam_policy.cloud_console["deploy_guardrails"].policy, aws_iam_policy.cloud_console_workload_boundary[0].policy] :
      toset([for s in jsondecode(doc).Statement : s.Sid if s.Effect == "Deny"]) == toset([
        "DenyWalletAndAuthorityIam", "DenyAssumeConsoleRoles", "DenyBoundaryChange", "DenyReaderParameters",
        "DenyReaderKeys",
      ])
    ])
    error_message = "Deploy and boundary must deny wallet/authority IAM, assuming console roles, boundary changes and reader SSM/KMS."
  }

  # Boundary.
  assert {
    condition = [
      for s in jsondecode(aws_iam_policy.cloud_console_workload_boundary[0].policy).Statement : s.Resource
      if s.Effect == "Allow" && contains(flatten([s.Action]), "sts:AssumeRole")
      ] == [[
        "arn:aws:iam::482881544723:role/obsidion-staging-cloud-console-reader",
        "arn:aws:iam::478111025638:role/obsidion-prod-cloud-console-reader",
    ]]
    error_message = "The boundary may allow sts:AssumeRole only on the exact reader role ARNs."
  }

  assert {
    condition = alltrue(flatten([
      for s in jsondecode(aws_iam_policy.cloud_console_workload_boundary[0].policy).Statement : [
        for r in flatten([s.Resource]) : strcontains(r, "parameter/cloud-console/")
      ] if s.Effect == "Allow" && anytrue([for a in flatten([s.Action]) : startswith(a, "ssm:")])
    ]))
    error_message = "The boundary may allow SSM only on /cloud-console/ central parameters."
  }

  assert {
    condition = [
      for s in jsondecode(aws_iam_policy.cloud_console_workload_boundary[0].policy).Statement : s.Condition
      if s.Sid == "DecryptCentralConfig"
      ] == [{
        StringEquals = {
          "kms:ViaService" = "ssm.eu-west-2.amazonaws.com"
          "kms:EncryptionContext:PARAMETER_ARN" = [
            "arn:aws:ssm:eu-west-2:482881544723:parameter/cloud-console/GOOGLE_CLIENT_ID",
            "arn:aws:ssm:eu-west-2:482881544723:parameter/cloud-console/GOOGLE_CLIENT_SECRET",
            "arn:aws:ssm:eu-west-2:482881544723:parameter/cloud-console/SESSION_KEYS",
            "arn:aws:ssm:eu-west-2:482881544723:parameter/cloud-console/CURSOR_KEY",
            "arn:aws:ssm:eu-west-2:482881544723:parameter/cloud-console/ENVIRONMENTS",
          ]
        }
    }]
    error_message = "Decrypt in the boundary must be limited to SSM and the five central parameters."
  }
}

# Before the account owner's bootstrap: no CloudFront or Application Auto Scaling access at all, so no
# create-then-claim path exists.
run "enabled_before_bootstrap" {
  command = plan

  variables {
    cloud_console = {
      vpc_id           = "vpc-0123456789abcdef0"
      route53_zone_id  = "Z0FIXTURE"
      host             = "console.fixture.invalid"
      reader_role_arns = []
    }
  }

  assert {
    condition = [
      for a in flatten([for p in aws_iam_policy.cloud_console : [for s in jsondecode(p.policy).Statement : s.Action if s.Effect == "Allow"]]) : a
      if startswith(a, "cloudfront:") || startswith(a, "application-autoscaling:")
    ] == ["application-autoscaling:Describe*"]
    error_message = "Without a recorded distribution and scalable target the console roles may only describe scaling."
  }
}

run "enabled_without_readers" {
  command = plan

  variables {
    cloud_console = {
      vpc_id           = "vpc-0123456789abcdef0"
      route53_zone_id  = "Z0FIXTURE"
      host             = "console.fixture.invalid"
      reader_role_arns = []
    }
  }

  assert {
    condition = !anytrue([
      for s in jsondecode(aws_iam_policy.cloud_console_workload_boundary[0].policy).Statement :
      s.Effect == "Allow" && contains(flatten([s.Action]), "sts:AssumeRole")
    ])
    error_message = "Without reader roles the boundary must not allow sts:AssumeRole."
  }
}

run "reject_bad_vpc_id" {
  command = plan

  variables {
    cloud_console = {
      vpc_id           = "vpc-123"
      route53_zone_id  = "Z0FIXTURE"
      host             = "console.fixture.invalid"
      reader_role_arns = []
    }
  }

  expect_failures = [var.cloud_console]
}

run "reject_lowercase_zone_id" {
  command = plan

  variables {
    cloud_console = {
      vpc_id           = "vpc-0123456789abcdef0"
      route53_zone_id  = "z0fixture"
      host             = "console.fixture.invalid"
      reader_role_arns = []
    }
  }

  expect_failures = [var.cloud_console]
}

run "reject_uppercase_host" {
  command = plan

  variables {
    cloud_console = {
      vpc_id           = "vpc-0123456789abcdef0"
      route53_zone_id  = "Z0FIXTURE"
      host             = "Console.fixture.invalid"
      reader_role_arns = []
    }
  }

  expect_failures = [var.cloud_console]
}

run "reject_trailing_dot_host" {
  command = plan

  variables {
    cloud_console = {
      vpc_id           = "vpc-0123456789abcdef0"
      route53_zone_id  = "Z0FIXTURE"
      host             = "console.fixture.invalid."
      reader_role_arns = []
    }
  }

  expect_failures = [var.cloud_console]
}

run "reject_reader_pattern" {
  command = plan

  variables {
    cloud_console = {
      vpc_id           = "vpc-0123456789abcdef0"
      route53_zone_id  = "Z0FIXTURE"
      host             = "console.fixture.invalid"
      reader_role_arns = ["arn:aws:iam::482881544723:role/obsidion-*-cloud-console-reader"]
    }
  }

  expect_failures = [var.cloud_console]
}

run "reject_other_reader_name" {
  command = plan

  variables {
    cloud_console = {
      vpc_id           = "vpc-0123456789abcdef0"
      route53_zone_id  = "Z0FIXTURE"
      host             = "console.fixture.invalid"
      reader_role_arns = ["arn:aws:iam::482881544723:role/cloud-console-staging-reader"]
    }
  }

  expect_failures = [var.cloud_console]
}

run "reject_wildcard_distribution_id" {
  command = plan

  variables {
    cloud_console = {
      vpc_id           = "vpc-0123456789abcdef0"
      route53_zone_id  = "Z0FIXTURE"
      host             = "console.fixture.invalid"
      reader_role_arns = []
      distribution_id  = "*"
    }
  }

  expect_failures = [var.cloud_console]
}

run "reject_wildcard_scalable_target_arn" {
  command = plan

  variables {
    cloud_console = {
      vpc_id              = "vpc-0123456789abcdef0"
      route53_zone_id     = "Z0FIXTURE"
      host                = "console.fixture.invalid"
      reader_role_arns    = []
      scalable_target_arn = "arn:aws:application-autoscaling:eu-west-2:482881544723:scalable-target/*"
    }
  }

  expect_failures = [var.cloud_console]
}

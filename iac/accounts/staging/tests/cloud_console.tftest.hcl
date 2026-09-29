# cloud_console input contract and the Route 53 access it grants (cloud-console.tf). The mock providers
# make no AWS calls, and every run only plans. .github/scripts/tf-check.sh runs this file.

mock_provider "aws" {
  mock_data "aws_caller_identity" {
    defaults = { account_id = "482881544723" }
  }
  mock_data "aws_iam_openid_connect_provider" {
    defaults = { arn = "arn:aws:iam::482881544723:oidc-provider/token.actions.githubusercontent.com" }
  }
  # The provider validates policy arguments as IAM JSON.
  mock_data "aws_iam_policy_document" {
    defaults = { json = "{\"Version\":\"2012-10-17\",\"Statement\":[]}" }
  }
}

mock_provider "aws" {
  alias = "us_east_1"
}

run "disabled_by_default" {
  command = plan

  assert {
    condition     = length(aws_iam_policy.cloud_console) == 0 && length(module.cloud_console_role) == 0
    error_message = "cloud_console = null must create no console role or policy."
  }
}

run "external_dns_grants_no_route53" {
  command = plan

  variables {
    cloud_console = {
      vpc_id              = "vpc-0123456789abcdef0"
      dns_mode            = "external"
      reader_role_arns    = ["arn:aws:iam::482881544723:role/obsidion-staging-cloud-console-reader"]
      distribution_id     = "E0000000000000"
      scalable_target_arn = "arn:aws:application-autoscaling:eu-west-2:482881544723:scalable-target/0123456789abcdef0123"
    }
  }

  assert {
    condition = alltrue([
      for policy in concat(values(aws_iam_policy.cloud_console), aws_iam_policy.cloud_console_workload_boundary) :
      !strcontains(lower(policy.policy), "route53")
    ])
    error_message = "With dns_mode external, no console policy or boundary may mention Route 53."
  }

  assert {
    condition = [for statement in jsondecode(aws_iam_policy.cloud_console["read"].policy).Statement : statement.Sid] == [
      "DescribeAccountWide", "ReadConsoleEcr", "ReadConsoleRoles", "ReadConsoleTable", "ReadConsoleLogGroups",
      "ReadConsoleDistribution", "ReadConsoleScalingTags",
    ]
    error_message = "External DNS must keep every other read statement."
  }

  assert {
    condition = [for statement in jsondecode(aws_iam_policy.cloud_console["deploy_network"].policy).Statement : statement.Sid] == [
      "CreateSecurityGroupInConsoleVpc", "CreateTaggedSecurityGroup", "TagSecurityGroupOnCreate",
      "ManageConsoleSecurityGroups", "ConsoleSecurityGroupRules", "TagSecurityGroupRuleOnCreate",
      "ManageConsoleSecurityGroupRuleTags", "ManageConsoleLoadBalancer", "ManageConsoleDistribution",
    ]
    error_message = "External DNS must keep every other network statement."
  }

  assert {
    condition     = contains([for statement in jsondecode(aws_iam_policy.cloud_console["deploy_runtime"].policy).Statement : statement.Sid], "ManageConsoleScaling")
    error_message = "External DNS must keep the scalable target grant."
  }

  assert {
    condition = (
      module.cloud_console_role["plan"].subjects == ["repo:aztec-labs-eng@278675722/cloud-console@1385837775:pull_request"] &&
      module.cloud_console_role["deploy"].subjects == ["repo:aztec-labs-eng@278675722/cloud-console@1385837775:environment:cloud-console"] &&
      module.cloud_console_role["publish"].subjects == ["repo:aztec-labs-eng@278675722/cloud-console@1385837775:environment:cloud-console-publish"]
    )
    error_message = "The console roles must keep their immutable OIDC subjects."
  }

  assert {
    condition = sort(keys(aws_iam_role_policy_attachment.cloud_console)) == sort([
      "deploy/deploy_guardrails", "deploy/deploy_network", "deploy/deploy_runtime", "deploy/read", "deploy/state_write",
      "plan/read", "plan/state_read", "publish/publish",
    ])
    error_message = "External DNS must not change which policies each role has."
  }
}

run "managed_dns_grants_the_zone_and_host" {
  command = plan

  variables {
    cloud_console = {
      vpc_id           = "vpc-0123456789abcdef0"
      dns_mode         = "managed"
      route53_zone_id  = "Z0000000000EXAMPLE"
      host             = "console.staging.zk.money"
      reader_role_arns = []
    }
  }

  assert {
    condition     = contains(jsondecode(aws_iam_policy.cloud_console["read"].policy).Statement[0].Action, "route53:GetChange")
    error_message = "Managed DNS needs route53:GetChange to wait for the record change."
  }

  assert {
    condition = one([
      for statement in jsondecode(aws_iam_policy.cloud_console["read"].policy).Statement :
      statement.Resource if statement.Sid == "ReadConsoleZone"
    ]) == "arn:aws:route53:::hostedzone/Z0000000000EXAMPLE"
    error_message = "Managed DNS must read exactly the configured zone."
  }

  assert {
    condition = one([
      for statement in jsondecode(aws_iam_policy.cloud_console["deploy_network"].policy).Statement :
      statement if statement.Sid == "ConsoleHostRecord"
      ]) == {
      Sid      = "ConsoleHostRecord"
      Effect   = "Allow"
      Action   = "route53:ChangeResourceRecordSets"
      Resource = "arn:aws:route53:::hostedzone/Z0000000000EXAMPLE"
      Condition = {
        "ForAllValues:StringEquals" = {
          "route53:ChangeResourceRecordSetsNormalizedRecordNames" = ["console.staging.zk.money"]
          "route53:ChangeResourceRecordSetsRecordTypes"           = ["A", "AAAA"]
        }
        Null = {
          "route53:ChangeResourceRecordSetsNormalizedRecordNames" = "false"
          "route53:ChangeResourceRecordSetsRecordTypes"           = "false"
        }
      }
    }
    error_message = "Managed DNS must allow only A and AAAA changes of host in the configured zone."
  }
}

# A configuration written before dns_mode existed keeps its meaning.
run "managed_dns_is_the_default" {
  command = plan

  variables {
    cloud_console = {
      vpc_id           = "vpc-0123456789abcdef0"
      route53_zone_id  = "Z0000000000EXAMPLE"
      host             = "console.staging.zk.money"
      reader_role_arns = []
    }
  }

  assert {
    condition     = contains([for statement in jsondecode(aws_iam_policy.cloud_console["deploy_network"].policy).Statement : statement.Sid], "ConsoleHostRecord")
    error_message = "Without dns_mode, the configuration must keep the managed host record grant."
  }
}

run "external_dns_rejects_a_zone" {
  command = plan

  variables {
    cloud_console = {
      vpc_id           = "vpc-0123456789abcdef0"
      dns_mode         = "external"
      route53_zone_id  = "Z0000000000EXAMPLE"
      reader_role_arns = []
    }
  }

  expect_failures = [var.cloud_console]
}

run "external_dns_rejects_a_host" {
  command = plan

  variables {
    cloud_console = {
      vpc_id           = "vpc-0123456789abcdef0"
      dns_mode         = "external"
      host             = "console.zk.money"
      reader_role_arns = []
    }
  }

  expect_failures = [var.cloud_console]
}

run "managed_dns_requires_a_zone" {
  command = plan

  variables {
    cloud_console = {
      vpc_id           = "vpc-0123456789abcdef0"
      dns_mode         = "managed"
      host             = "console.staging.zk.money"
      reader_role_arns = []
    }
  }

  expect_failures = [var.cloud_console]
}

run "managed_dns_requires_a_host" {
  command = plan

  variables {
    cloud_console = {
      vpc_id           = "vpc-0123456789abcdef0"
      route53_zone_id  = "Z0000000000EXAMPLE"
      reader_role_arns = []
    }
  }

  expect_failures = [var.cloud_console]
}

run "unknown_dns_mode" {
  command = plan

  variables {
    cloud_console = {
      vpc_id           = "vpc-0123456789abcdef0"
      dns_mode         = "production"
      reader_role_arns = []
    }
  }

  expect_failures = [var.cloud_console]
}

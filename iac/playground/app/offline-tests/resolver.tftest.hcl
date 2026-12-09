# Run with Terraform 1.11+ to override ACM's computed validation records during planning.
mock_provider "aws" {
  override_during = plan
  mock_data "aws_caller_identity" {
    defaults = { account_id = "123456789012" }
  }
  mock_data "aws_iam_policy_document" {
    defaults = { json = "{\"Version\":\"2012-10-17\",\"Statement\":[]}" }
  }
  mock_data "aws_region" {
    defaults = { region = "eu-west-2" }
  }
  mock_data "aws_ssm_parameter" {
    defaults = {
      value = <<-JSON
        {
          "core": {
            "vpc_id": "vpc-123",
            "nat_public_ips": ["192.0.2.1"],
            "private_subnet_ids": ["subnet-123", "subnet-234"],
            "alb_dns_name": "example.eu-west-2.elb.amazonaws.com",
            "alb_arn_suffix": "app/playground/abc",
            "alb_https_listener_arn": "arn:aws:elasticloadbalancing:eu-west-2:123456789012:listener/app/playground/abc/def",
            "alb_security_group_id": "sg-123",
            "rds_endpoint": "example.eu-west-2.rds.amazonaws.com",
            "rds_identifier": "obsidion-plyg-db",
            "rds_master_secret_arn": "arn:aws:secretsmanager:eu-west-2:123456789012:secret:rds!x",
            "rds_port": 5432,
            "rds_security_group_id": "sg-234",
            "ecs_cluster_arn": "arn:aws:ecs:eu-west-2:123456789012:cluster/obsidion-plyg-cluster",
            "ecs_cluster_name": "obsidion-plyg-cluster",
            "ecs_task_execution_role_arn": "arn:aws:iam::123456789012:role/obsidion-plyg-ecs-execution",
            "ecs_tasks_security_group_id": "sg-345"
          },
          "ecr_url": "123456789012.dkr.ecr.eu-west-2.amazonaws.com/obsidion-plyg",
          "buildcache_url": "123456789012.dkr.ecr.eu-west-2.amazonaws.com/obsidion-plyg-buildcache",
          "bastion_instance_id": "i-123",
          "edge_certificate_arn": "arn:aws:acm:us-east-1:123456789012:certificate/00000000-0000-0000-0000-000000000001"
        }
      JSON
    }
  }
  mock_data "aws_ecr_image" {
    defaults = { image_digest = "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }
  }
  mock_resource "aws_acm_certificate" {
    defaults = {
      arn = "arn:aws:acm:eu-west-2:123456789012:certificate/00000000-0000-0000-0000-000000000002"
      domain_validation_options = [{
        domain_name           = "*.migr-a.plyg.zk.money"
        resource_record_name  = "_a.migr-a.plyg.zk.money"
        resource_record_type  = "CNAME"
        resource_record_value = "_b.acm-validations.aws."
      }]
    }
  }
}

mock_provider "aws" {
  alias           = "us_east_1"
  override_during = plan
  mock_data "aws_iam_policy_document" {
    defaults = { json = "{\"Version\":\"2012-10-17\",\"Statement\":[]}" }
  }
  mock_resource "aws_acm_certificate" {
    defaults = {
      arn = "arn:aws:acm:us-east-1:123456789012:certificate/00000000-0000-0000-0000-000000000003"
      domain_validation_options = [{
        domain_name           = "*.migr-a.plyg.zk.money"
        resource_record_name  = "_a.migr-a.plyg.zk.money"
        resource_record_type  = "CNAME"
        resource_record_value = "_b.acm-validations.aws."
      }]
    }
  }
}

mock_provider "random" {
  override_during = plan
  mock_resource "random_password" {
    defaults = { result = "mockOriginVerificationHeader" }
  }
}

variables {
  deployment                           = "migr-a"
  profile_generation                   = "v6"
  deployment_listener_priority         = 1400
  service_domain                       = "migr-a.plyg.zk.money"
  enable_zkmoney_api                   = false
  aws_account_id                       = "123456789012"
  account_service_track_deployed_image = false
}

run "legacy_app" {
  command = plan

  assert {
    condition     = output.resolver_public_url == null && length(aws_ecs_service.resolver) == 0 && length(module.resolver_edge) == 0
    error_message = "A legacy app must not get resolver infrastructure."
  }
}

run "prepare_without_runtime" {
  command = plan

  variables {
    playground_resolver = {}
  }

  assert {
    condition     = output.resolver_public_url == "https://resolver-migr-a.plyg.zk.money" && length(aws_ecs_task_definition.resolver) == 0 && length(aws_ecs_service.resolver) == 0
    error_message = "Resolver preparation must publish the route without starting a task."
  }
  assert {
    condition     = length(aws_lb_listener_rule.resolver[0].condition) == 2 && aws_vpc_security_group_ingress_rule.resolver_alb[0].referenced_security_group_id == "sg-123"
    error_message = "The listener must match host and origin verification, and only the ALB may enter the task."
  }
}

run "serve_pinned_runtime" {
  command = plan

  variables {
    playground_resolver = {
      runtime = {
        name_registry_address   = "0x0000000000000000000000000000000000000001"
        resolver_address        = "0x0000000000000000000000000000000000000002"
        deposit_token_addresses = ["0x0000000000000000000000000000000000000003"]
        operator_address        = "0x0000000000000000000000000000000000000004"
        source_commit           = "1111111111111111111111111111111111111111"
        image_digest            = "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
      }
    }
  }

  assert {
    condition = (
      length(aws_ecs_service.resolver) == 1 &&
      aws_ecs_service.resolver[0].desired_count == 1 &&
      aws_ecs_service.resolver[0].deployment_maximum_percent == 100 &&
      aws_ecs_service.resolver[0].deployment_minimum_healthy_percent == 0 &&
      aws_ecs_service.resolver[0].availability_zone_rebalancing == "DISABLED" &&
      aws_lb_target_group.resolver[0].deregistration_delay == "0"
    )
    error_message = "A resolver must permit downtime rather than two serving tasks during rollout."
  }
  assert {
    condition = (
      output.resolver_runtime.operator_address == "0x0000000000000000000000000000000000000004" &&
      data.aws_ecr_image.resolver[0].image_tag == "resolver-service-1111111111111111111111111111111111111111" &&
      aws_ecs_task_definition.resolver[0].task_role_arn == null
    )
    error_message = "The release must expose its operator, pin the image to the source cut and give the resolver no runtime AWS credentials."
  }
  assert {
    condition = (
      aws_lb_listener_rule.resolver[0].priority == 201 &&
      aws_route53_record.resolver["A"].name == "resolver-migr-a.plyg.zk.money" &&
      alltrue([
        for secret in jsondecode(aws_ecs_task_definition.resolver[0].container_definitions)[0].secrets :
        startswith(secret.valueFrom, "arn:aws:ssm:eu-west-2:123456789012:parameter/obsidion/plyg/deployments/migr-a/")
      ])
    )
    error_message = "The first app must use its own listener rule, DNS record and secret namespace."
  }
}

run "serve_sibling_on_same_foundation" {
  command = plan

  variables {
    deployment                   = "migr-b"
    deployment_listener_priority = 1402
    service_domain               = "migr-b.plyg.zk.money"
    playground_resolver = {
      runtime = {
        name_registry_address   = "0x0000000000000000000000000000000000000011"
        resolver_address        = "0x0000000000000000000000000000000000000012"
        deposit_token_addresses = ["0x0000000000000000000000000000000000000013"]
        operator_address        = "0x0000000000000000000000000000000000000014"
        source_commit           = "1111111111111111111111111111111111111111"
        image_digest            = "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
      }
    }
  }

  override_resource {
    target          = module.app_tier.aws_acm_certificate.alb
    override_during = plan
    values = {
      arn = "arn:aws:acm:eu-west-2:123456789012:certificate/00000000-0000-0000-0000-000000000004"
      domain_validation_options = [{
        domain_name           = "*.migr-b.plyg.zk.money"
        resource_record_name  = "_a.migr-b.plyg.zk.money"
        resource_record_type  = "CNAME"
        resource_record_value = "_b.acm-validations.aws."
      }]
    }
  }
  override_resource {
    target          = module.app_tier.aws_acm_certificate.edge
    override_during = plan
    values = {
      arn = "arn:aws:acm:us-east-1:123456789012:certificate/00000000-0000-0000-0000-000000000005"
      domain_validation_options = [{
        domain_name           = "*.migr-b.plyg.zk.money"
        resource_record_name  = "_a.migr-b.plyg.zk.money"
        resource_record_type  = "CNAME"
        resource_record_value = "_b.acm-validations.aws."
      }]
    }
  }

  assert {
    condition = (
      aws_ecs_service.resolver[0].cluster == run.serve_pinned_runtime.resolver_runtime.cluster_arn &&
      aws_ecs_service.resolver[0].name != run.serve_pinned_runtime.resolver_runtime.service_name &&
      output.resolver_public_url == "https://resolver-migr-b.plyg.zk.money" &&
      output.resolver_public_url != run.serve_pinned_runtime.resolver_public_url &&
      aws_lb_listener_rule.resolver[0].listener_arn == "arn:aws:elasticloadbalancing:eu-west-2:123456789012:listener/app/playground/abc/def" &&
      aws_lb_listener_rule.resolver[0].priority == 202 &&
      aws_route53_record.resolver["A"].name == "resolver-migr-b.plyg.zk.money"
    )
    error_message = "The sibling must share the playground foundation without reusing the first resolver's service or route."
  }
  assert {
    condition = toset([
      for secret in jsondecode(aws_ecs_task_definition.resolver[0].container_definitions)[0].secrets :
      secret.valueFrom
      ]) == toset([
      "arn:aws:ssm:eu-west-2:123456789012:parameter/obsidion/plyg/deployments/migr-b/resolver-service/CIRCUIT_PRIVATE_KEY",
      "arn:aws:ssm:eu-west-2:123456789012:parameter/obsidion/plyg/deployments/migr-b/resolver-service/DATABASE_URL",
      "arn:aws:ssm:eu-west-2:123456789012:parameter/obsidion/plyg/deployments/migr-b/common/L1_RPC_URL",
    ])
    error_message = "The sibling task must read only its own database, circuit key and RPC parameters."
  }
}

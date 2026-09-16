mock_provider "aws" {}

variables {
  registration_fee     = "5000000000000000000"
  registration_min     = "9500000000000000000"
  generation           = "fresh"
  image                = "482881544723.dkr.ecr.eu-west-2.amazonaws.com/backend@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
  profile_sha256       = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
  profile_version      = "0.12.0"
  listener_priority    = 1100
  origin_verify_secret = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUV"
  bootstrap = {
    vpc_id               = "vpc-00000000000000001"
    subnet_ids           = ["subnet-00000000000000001"]
    cluster_arn          = "arn:aws:ecs:eu-west-2:482881544723:cluster/staging"
    execution_role_arn   = "arn:aws:iam::482881544723:role/task-execution"
    security_group_id    = "sg-00000000000000001"
    listener_arn         = "arn:aws:elasticloadbalancing:eu-west-2:482881544723:listener/app/staging/0123456789abcdef/0123456789abcdef"
    alb_dns_name         = "staging.eu-west-2.elb.amazonaws.com"
    certificate_arn      = "arn:aws:acm:us-east-1:482881544723:certificate/00000000-0000-0000-0000-000000000001"
    web_acl_arn          = "arn:aws:wafv2:us-east-1:482881544723:global/webacl/staging/00000000-0000-0000-0000-000000000001"
    zone_id              = "ZSTAGING"
    domain_owner_key_arn = "arn:aws:kms:eu-west-2:482881544723:key/00000000-0000-0000-0000-000000000001"
    runtime_secret_arns  = ["arn:aws:ssm:eu-west-2:482881544723:parameter/obsidion/staging/account-service/*"]
  }
}

run "prepare_without_activation" {
  command = plan
  assert {
    condition     = length(aws_ecs_service.api) == 0
    error_message = "Preparing the migration task must not start the API."
  }
  assert {
    condition     = aws_ecs_task_definition.candidate.skip_destroy
    error_message = "Preserve prior task revisions during candidate preparation."
  }
  assert {
    condition     = jsondecode(aws_ecs_task_definition.candidate.container_definitions)[0].image == var.image
    error_message = "Pin the migration and API image to the reviewed digest."
  }
  assert {
    condition     = { for e in jsondecode(aws_ecs_task_definition.candidate.container_definitions)[0].environment : e.name => e.value }["ACCOUNT_DATABASE_SCHEMA"] == "account_fresh"
    error_message = "Use the generation database schema."
  }
}

run "activate_migrated_revision" {
  command = plan
  variables {
    active_task_definition = "arn:aws:ecs:eu-west-2:482881544723:task-definition/account-gen-fresh:7"
  }
  assert {
    condition     = aws_ecs_service.api[0].task_definition == var.active_task_definition && aws_ecs_service.api[0].desired_count == 1
    error_message = "Activate the exact reviewed task revision with Terraform-owned capacity."
  }
  assert {
    condition     = !aws_ecs_service.api[0].deployment_circuit_breaker[0].rollback
    error_message = "Do not roll back the application after a database migration."
  }
}

run "prepare_preserves_active_revision" {
  command = plan
  variables {
    active_task_definition = "arn:aws:ecs:eu-west-2:482881544723:task-definition/account-gen-fresh:7"
    image                  = "482881544723.dkr.ecr.eu-west-2.amazonaws.com/backend@sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"
  }
  assert {
    condition     = aws_ecs_service.api[0].task_definition == var.active_task_definition
    error_message = "Candidate preparation must keep the current service on its active revision."
  }
  assert {
    condition     = jsondecode(aws_ecs_task_definition.candidate.container_definitions)[0].image == var.image
    error_message = "The candidate can change independently of the active service."
  }
}

run "reject_other_generation" {
  command = plan
  variables {
    active_task_definition = "arn:aws:ecs:eu-west-2:482881544723:task-definition/account-service:7"
  }
  expect_failures = [aws_ecs_service.api[0]]
}

run "reject_mutable_image" {
  command = plan
  variables {
    image = "482881544723.dkr.ecr.eu-west-2.amazonaws.com/backend:latest"
  }
  expect_failures = [var.image]
}

run "reject_foreign_image" {
  command = plan
  variables {
    image = "999999999999.dkr.ecr.eu-west-2.amazonaws.com/backend@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
  }
  expect_failures = [var.image]
}

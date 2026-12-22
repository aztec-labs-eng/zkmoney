# Plans the root against mocked providers: the services' names agree with the backend's, and each service keeps its
# recorded release. Run with `terraform test` after `terraform init -backend=false` (tf-check.sh does).

mock_provider "aws" {
  mock_data "aws_iam_policy_document" {
    defaults = { json = "{\"Version\":\"2012-10-17\",\"Statement\":[]}" }
  }
  mock_resource "aws_kms_key" {
    defaults = { arn = "arn:aws:kms:eu-west-2:537528034684:key/00000000-0000-0000-0000-000000000000", key_id = "00000000-0000-0000-0000-000000000000" }
  }
  mock_resource "aws_secretsmanager_secret" {
    defaults = { arn = "arn:aws:secretsmanager:eu-west-2:537528034684:secret:x-AbCdEf" }
  }
  mock_resource "aws_iam_role" {
    defaults = { arn = "arn:aws:iam::537528034684:role/x" }
  }
  mock_resource "aws_iam_instance_profile" {
    defaults = { arn = "arn:aws:iam::537528034684:instance-profile/x" }
  }
  mock_resource "aws_lambda_function" {
    defaults = { arn = "arn:aws:lambda:eu-west-2:537528034684:function:x", invoke_arn = "arn:aws:apigateway:eu-west-2:lambda:path/2015-03-31/functions/arn:aws:lambda:eu-west-2:537528034684:function:x/invocations", version = "1" }
  }
  mock_resource "aws_cloudwatch_log_group" {
    defaults = { arn = "arn:aws:logs:eu-west-2:537528034684:log-group:x" }
  }
  mock_resource "aws_cloudwatch_event_rule" {
    defaults = { arn = "arn:aws:events:eu-west-2:537528034684:rule/x" }
  }
  mock_resource "aws_s3_bucket" {
    defaults = { arn = "arn:aws:s3:::x" }
  }
  mock_resource "aws_ecr_repository" {
    defaults = { arn = "arn:aws:ecr:eu-west-2:537528034684:repository/x", repository_url = "537528034684.dkr.ecr.eu-west-2.amazonaws.com/x" }
  }
  mock_resource "aws_ssm_parameter" {
    defaults = { arn = "arn:aws:ssm:eu-west-2:537528034684:parameter/x" }
  }
  mock_resource "aws_service_discovery_service" {
    defaults = { arn = "arn:aws:servicediscovery:eu-west-2:537528034684:service/srv-x" }
  }
  mock_resource "aws_ecs_task_definition" {
    defaults = { arn = "arn:aws:ecs:eu-west-2:537528034684:task-definition/x:1" }
  }
}

mock_provider "aws" {
  alias = "us_east_1"
  mock_data "aws_iam_policy_document" {
    defaults = { json = "{\"Version\":\"2012-10-17\",\"Statement\":[]}" }
  }
  mock_resource "aws_kms_key" {
    defaults = { arn = "arn:aws:kms:eu-west-2:537528034684:key/00000000-0000-0000-0000-000000000000", key_id = "00000000-0000-0000-0000-000000000000" }
  }
  mock_resource "aws_secretsmanager_secret" {
    defaults = { arn = "arn:aws:secretsmanager:eu-west-2:537528034684:secret:x-AbCdEf" }
  }
  mock_resource "aws_iam_role" {
    defaults = { arn = "arn:aws:iam::537528034684:role/x" }
  }
  mock_resource "aws_iam_instance_profile" {
    defaults = { arn = "arn:aws:iam::537528034684:instance-profile/x" }
  }
  mock_resource "aws_lambda_function" {
    defaults = { arn = "arn:aws:lambda:eu-west-2:537528034684:function:x", invoke_arn = "arn:aws:apigateway:eu-west-2:lambda:path/2015-03-31/functions/arn:aws:lambda:eu-west-2:537528034684:function:x/invocations", version = "1" }
  }
  mock_resource "aws_cloudwatch_log_group" {
    defaults = { arn = "arn:aws:logs:eu-west-2:537528034684:log-group:x" }
  }
  mock_resource "aws_cloudwatch_event_rule" {
    defaults = { arn = "arn:aws:events:eu-west-2:537528034684:rule/x" }
  }
  mock_resource "aws_s3_bucket" {
    defaults = { arn = "arn:aws:s3:::x" }
  }
  mock_resource "aws_ecr_repository" {
    defaults = { arn = "arn:aws:ecr:eu-west-2:537528034684:repository/x", repository_url = "537528034684.dkr.ecr.eu-west-2.amazonaws.com/x" }
  }
  mock_resource "aws_ssm_parameter" {
    defaults = { arn = "arn:aws:ssm:eu-west-2:537528034684:parameter/x" }
  }
  mock_resource "aws_service_discovery_service" {
    defaults = { arn = "arn:aws:servicediscovery:eu-west-2:537528034684:service/srv-x" }
  }
  mock_resource "aws_ecs_task_definition" {
    defaults = { arn = "arn:aws:ecs:eu-west-2:537528034684:task-definition/x:1" }
  }
}

mock_provider "random" {}
mock_provider "archive" {}

override_data {
  target = module.oxide_periphery.data.aws_subnets.app["public"]
  values = { ids = ["subnet-pub-b", "subnet-pub-a"] }
}
override_data {
  target = module.oxide_periphery.data.aws_subnets.app["private"]
  values = { ids = ["subnet-prv-b", "subnet-prv-a"] }
}
override_data {
  target = module.oxide_periphery.data.aws_subnet.app["subnet-pub-a"]
  values = { availability_zone = "eu-west-2a" }
}
override_data {
  target = module.oxide_periphery.data.aws_subnet.app["subnet-pub-b"]
  values = { availability_zone = "eu-west-2b" }
}
override_data {
  target = module.oxide_periphery.data.aws_subnet.app["subnet-prv-a"]
  values = { availability_zone = "eu-west-2a" }
}
override_data {
  target = module.oxide_periphery.data.aws_subnet.app["subnet-prv-b"]
  values = { availability_zone = "eu-west-2b" }
}
override_data {
  target = data.aws_ssm_parameter.alert_topic_arn
  values = { insecure_value = "arn:aws:sns:eu-west-2:537528034684:obsidion-alerts" }
}
override_data {
  target = data.aws_caller_identity.current
  values = { account_id = "537528034684" }
}

run "dev_names_match_the_backend" {
  command = plan
  variables {
    environment = "dev"
  }
  override_data {
    target = data.aws_caller_identity.current
    values = { account_id = "537528034684" }
  }
  override_data {
    target = data.aws_ssm_parameters_by_path.release
    values = { names = [], values = [] }
  }
  assert {
    condition     = local.tier == "dev" && local.oxide_environment == "v6-dev"
    error_message = "targets/<target>.json gives the target another tier or Oxide environment."
  }
  assert {
    condition     = alltrue([for fact in concat(values(aws_ssm_parameter.fact), values(aws_ssm_parameter.image_fact)) : startswith(fact.name, "${local.periphery_names.factsPath}/")])
    error_message = "The services' facts path differs from the backend's (ssm-facts.tf)."
  }
  assert {
    condition     = local.periphery_names.factsPath == replace(local.periphery_names.ssmPath, "oxide-periphery/", "facts/oxide-periphery/")
    error_message = "The facts and SSM paths are no longer siblings."
  }
  assert {
    condition     = local.periphery_names.factsPath == "/obsidion/dev/facts/oxide-periphery/dev" && local.periphery_names.ssmPath == "/obsidion/dev/oxide-periphery/dev"
    error_message = "The target's facts or SSM path moved."
  }
  assert {
    condition     = local.relayer_allow_unprofitable == true && jsonencode(local.l1_observer_token_symbols) == jsonencode(["TST", "sUSDS"])
    error_message = "The target's relayer or observer settings changed."
  }
  assert {
    condition     = local.global_otel_endpoint == "https://otel.aztec-labs.com"
    error_message = "The target's global metrics forwarding changed."
  }
  assert {
    condition     = local.permissions_boundary_arn == null
    error_message = "Only prod's roles carry the prod deploy role's boundary."
  }
  assert {
    condition     = aws_dynamodb_table.etherplan.name == "zkmoney-etherplan-${var.environment}" && aws_kms_alias.etherplan.name == "alias/zkmoney-etherplan-${var.environment}" && aws_s3_bucket.this["etherplan"].bucket == "zkmoney-etherplan-${var.environment}-${local.account_id}" && aws_s3_bucket.this["records"].bucket == "zkmoney-periphery-records-${var.environment}-${local.account_id}"
    error_message = "The backend no longer names its resources after the target the services use."
  }
  assert {
    condition     = output.l1_observer.function_name == "zkmoney-l1-observer-${var.environment}" && output.resolver == null && length(output.relayers) == 0 && local.releases.l1_observer == null
    error_message = "Without records, only the observer substrate exists, named after the target."
  }
}

run "devnext_names_match_the_backend" {
  command = plan
  variables {
    environment = "devnext"
  }
  override_data {
    target = data.aws_caller_identity.current
    values = { account_id = "537528034684" }
  }
  override_data {
    target = data.aws_ssm_parameters_by_path.release
    values = { names = [], values = [] }
  }
  assert {
    condition     = local.tier == "dev" && local.oxide_environment == "devnext"
    error_message = "targets/<target>.json gives the target another tier or Oxide environment."
  }
  assert {
    condition     = alltrue([for fact in concat(values(aws_ssm_parameter.fact), values(aws_ssm_parameter.image_fact)) : startswith(fact.name, "${local.periphery_names.factsPath}/")])
    error_message = "The services' facts path differs from the backend's (ssm-facts.tf)."
  }
  assert {
    condition     = local.periphery_names.factsPath == replace(local.periphery_names.ssmPath, "oxide-periphery/", "facts/oxide-periphery/")
    error_message = "The facts and SSM paths are no longer siblings."
  }
  assert {
    condition     = local.periphery_names.factsPath == "/obsidion/dev/facts/oxide-periphery/devnext" && local.periphery_names.ssmPath == "/obsidion/dev/oxide-periphery/devnext"
    error_message = "The target's facts or SSM path moved."
  }
  assert {
    condition     = local.relayer_allow_unprofitable == true && jsonencode(local.l1_observer_token_symbols) == jsonencode([])
    error_message = "The target's relayer or observer settings changed."
  }
  assert {
    condition     = local.global_otel_endpoint == null
    error_message = "The target's global metrics forwarding changed."
  }
  assert {
    condition     = local.permissions_boundary_arn == null
    error_message = "Only prod's roles carry the prod deploy role's boundary."
  }
  assert {
    condition     = aws_dynamodb_table.etherplan.name == "zkmoney-etherplan-${var.environment}" && aws_kms_alias.etherplan.name == "alias/zkmoney-etherplan-${var.environment}" && aws_s3_bucket.this["etherplan"].bucket == "zkmoney-etherplan-${var.environment}-${local.account_id}" && aws_s3_bucket.this["records"].bucket == "zkmoney-periphery-records-${var.environment}-${local.account_id}"
    error_message = "The backend no longer names its resources after the target the services use."
  }
  assert {
    condition     = output.l1_observer.function_name == "zkmoney-l1-observer-${var.environment}" && output.resolver == null && length(output.relayers) == 0 && local.releases.l1_observer == null
    error_message = "Without records, only the observer substrate exists, named after the target."
  }
}

run "staging_names_match_the_backend" {
  command = plan
  variables {
    environment = "staging"
  }
  override_data {
    target = data.aws_caller_identity.current
    values = { account_id = "482881544723" }
  }
  override_data {
    target = data.aws_ssm_parameters_by_path.release
    values = { names = [], values = [] }
  }
  assert {
    condition     = local.tier == "staging" && local.oxide_environment == "v6-staging"
    error_message = "targets/<target>.json gives the target another tier or Oxide environment."
  }
  assert {
    condition     = alltrue([for fact in concat(values(aws_ssm_parameter.fact), values(aws_ssm_parameter.image_fact)) : startswith(fact.name, "${local.periphery_names.factsPath}/")])
    error_message = "The services' facts path differs from the backend's (ssm-facts.tf)."
  }
  assert {
    condition     = local.periphery_names.factsPath == replace(local.periphery_names.ssmPath, "oxide-periphery/", "facts/oxide-periphery/")
    error_message = "The facts and SSM paths are no longer siblings."
  }
  assert {
    condition     = local.periphery_names.factsPath == "/obsidion/staging/facts/oxide-periphery/staging" && local.periphery_names.ssmPath == "/obsidion/staging/oxide-periphery/staging"
    error_message = "The target's facts or SSM path moved."
  }
  assert {
    condition     = local.relayer_allow_unprofitable == true && jsonencode(local.l1_observer_token_symbols) == jsonencode([])
    error_message = "The target's relayer or observer settings changed."
  }
  assert {
    condition     = local.global_otel_endpoint == "https://otel.aztec-labs.com"
    error_message = "The target's global metrics forwarding changed."
  }
  assert {
    condition     = local.permissions_boundary_arn == null
    error_message = "Only prod's roles carry the prod deploy role's boundary."
  }
  assert {
    condition     = aws_dynamodb_table.etherplan.name == "zkmoney-etherplan-${var.environment}" && aws_kms_alias.etherplan.name == "alias/zkmoney-etherplan-${var.environment}" && aws_s3_bucket.this["etherplan"].bucket == "zkmoney-etherplan-${var.environment}-${local.account_id}" && aws_s3_bucket.this["records"].bucket == "zkmoney-periphery-records-${var.environment}-${local.account_id}"
    error_message = "The backend no longer names its resources after the target the services use."
  }
  assert {
    condition     = output.l1_observer.function_name == "zkmoney-l1-observer-${var.environment}" && output.resolver == null && length(output.relayers) == 0 && local.releases.l1_observer == null
    error_message = "Without records, only the observer substrate exists, named after the target."
  }
}

run "prod_names_match_the_backend" {
  command = plan
  variables {
    environment = "prod"
  }
  override_data {
    target = data.aws_caller_identity.current
    values = { account_id = "478111025638" }
  }
  override_data {
    target = data.aws_ssm_parameters_by_path.release
    values = { names = [], values = [] }
  }
  assert {
    condition     = local.tier == "prod" && local.oxide_environment == "v6-prod"
    error_message = "targets/<target>.json gives the target another tier or Oxide environment."
  }
  assert {
    condition     = alltrue([for fact in concat(values(aws_ssm_parameter.fact), values(aws_ssm_parameter.image_fact)) : startswith(fact.name, "${local.periphery_names.factsPath}/")])
    error_message = "The services' facts path differs from the backend's (ssm-facts.tf)."
  }
  assert {
    condition     = local.periphery_names.factsPath == replace(local.periphery_names.ssmPath, "oxide-periphery/", "facts/oxide-periphery/")
    error_message = "The facts and SSM paths are no longer siblings."
  }
  assert {
    condition     = local.periphery_names.factsPath == "/obsidion/prod/facts/oxide-periphery/prod" && local.periphery_names.ssmPath == "/obsidion/prod/oxide-periphery/prod"
    error_message = "The target's facts or SSM path moved."
  }
  assert {
    condition     = local.relayer_allow_unprofitable == false && jsonencode(local.l1_observer_token_symbols) == jsonencode([])
    error_message = "The target's relayer or observer settings changed."
  }
  assert {
    condition     = local.global_otel_endpoint == "https://otel.aztec-labs.com"
    error_message = "The target's global metrics forwarding changed."
  }
  assert {
    condition     = local.permissions_boundary_arn == "arn:aws:iam::478111025638:policy/github-actions-oxide-periphery-prod-boundary"
    error_message = "The prod roles no longer carry the prod deploy role's boundary, so its deploy can't create them."
  }
  assert {
    condition     = aws_dynamodb_table.etherplan.name == "zkmoney-etherplan-${var.environment}" && aws_kms_alias.etherplan.name == "alias/zkmoney-etherplan-${var.environment}" && aws_s3_bucket.this["etherplan"].bucket == "zkmoney-etherplan-${var.environment}-${local.account_id}" && aws_s3_bucket.this["records"].bucket == "zkmoney-periphery-records-${var.environment}-${local.account_id}"
    error_message = "The backend no longer names its resources after the target the services use."
  }
  assert {
    condition     = output.l1_observer.function_name == "zkmoney-l1-observer-${var.environment}" && output.resolver == null && length(output.relayers) == 0 && local.releases.l1_observer == null
    error_message = "Without records, only the observer substrate exists, named after the target."
  }
}

run "records_keep_every_service" {
  command = plan
  variables {
    environment = "dev"
  }
  override_data {
    target = data.aws_ssm_parameters_by_path.release
    values = {
      names  = ["/obsidion/dev/facts/oxide-periphery/dev/release/l1-observer", "/obsidion/dev/facts/oxide-periphery/dev/release/relayer/rly-a"]
      values = ["{\"image_digest\":\"sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\",\"manifest_url\":\"https://cdn.dev.zk.money/manifest/v6/v6-dev/releases.json\"}", "{\"aztec_node_url_parameter\":\"/obsidion/dev/oxide-periphery/dev/deploy/AZTEC_NODE_URL\",\"image_digest\":\"sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc\",\"major_version\":\"1\",\"manifest_url\":\"https://cdn.dev.zk.money/manifest/v6/v6-dev/releases.json\",\"policy\":{\"excludePortals\":null,\"payoutTokens\":null},\"portal\":\"0x5555555555555555555555555555555555555555\",\"rollup_version\":\"7\"}"]
    }
  }
  assert {
    condition     = local.releases.l1_observer.image_digest == "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
    error_message = "The recorded observer release is kept."
  }
  assert {
    condition     = keys(output.relayers) == ["rly-a"] && output.relayers["rly-a"].target == "dev" && output.relayers["rly-a"].environment == "v6-dev" && output.relayers["rly-a"].release_parameter_name == "/obsidion/dev/oxide-periphery/dev/relayer/rly-a/release" && output.relayers["rly-a"].log_group_name == "/zkmoney/relayer/dev/rly-a"
    error_message = "The recorded relayer is kept, named after the target, with the Oxide environment on its metrics."
  }
  assert {
    condition     = aws_ssm_parameter.relayer_release["rly-a"].value == local.recorded["relayer/rly-a"] && aws_ssm_parameter.release["l1-observer"].value == local.recorded["l1-observer"]
    error_message = "A run that sets no release rewrites no record."
  }
}

run "a_release_changes_only_its_own_record" {
  command = plan
  variables {
    environment = "dev"
    l1_observer = { image_digest = "sha256:dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd", manifest_url = "https://cdn.dev.zk.money/manifest/v6/v6-dev/releases.json" }
  }
  override_data {
    target = data.aws_ssm_parameters_by_path.release
    values = {
      names  = ["/obsidion/dev/facts/oxide-periphery/dev/release/l1-observer", "/obsidion/dev/facts/oxide-periphery/dev/release/relayer/rly-a"]
      values = ["{\"image_digest\":\"sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\",\"manifest_url\":\"https://cdn.dev.zk.money/manifest/v6/v6-dev/releases.json\"}", "{\"aztec_node_url_parameter\":\"/obsidion/dev/oxide-periphery/dev/deploy/AZTEC_NODE_URL\",\"image_digest\":\"sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc\",\"major_version\":\"1\",\"manifest_url\":\"https://cdn.dev.zk.money/manifest/v6/v6-dev/releases.json\",\"policy\":{\"excludePortals\":null,\"payoutTokens\":null},\"portal\":\"0x5555555555555555555555555555555555555555\",\"rollup_version\":\"7\"}"]
    }
  }
  assert {
    condition     = aws_ssm_parameter.release["l1-observer"].value == jsonencode(var.l1_observer) && aws_ssm_parameter.relayer_release["rly-a"].value == local.recorded["relayer/rly-a"]
    error_message = "The observer's record takes the new release, the relayer's stays."
  }
}

run "a_release_given_again_equals_its_record" {
  command = plan
  variables {
    environment = "dev"
    relayers    = { "rly-a" = { image_digest = "sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc", portal = "0x5555555555555555555555555555555555555555", major_version = "1", rollup_version = "7", manifest_url = "https://cdn.dev.zk.money/manifest/v6/v6-dev/releases.json", aztec_node_url_parameter = "/obsidion/dev/oxide-periphery/dev/deploy/AZTEC_NODE_URL" } }
  }
  override_data {
    target = data.aws_ssm_parameters_by_path.release
    values = {
      names  = ["/obsidion/dev/facts/oxide-periphery/dev/release/relayer/rly-a"]
      values = ["{\"aztec_node_url_parameter\":\"/obsidion/dev/oxide-periphery/dev/deploy/AZTEC_NODE_URL\",\"image_digest\":\"sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc\",\"major_version\":\"1\",\"manifest_url\":\"https://cdn.dev.zk.money/manifest/v6/v6-dev/releases.json\",\"policy\":{\"excludePortals\":null,\"payoutTokens\":null},\"portal\":\"0x5555555555555555555555555555555555555555\",\"rollup_version\":\"7\"}"]
    }
  }
  assert {
    condition     = local.release["relayer/rly-a"] == local.recorded["relayer/rly-a"]
    error_message = "Releasing the recorded inputs again plans no change."
  }
}

run "an_oxide_environment_is_not_a_target" {
  command = plan
  variables {
    environment = "v6-dev"
  }
  expect_failures = [var.environment]
}

# Applies the gateway's certificates first: the mocks give computed attributes values only at apply, and the
# certificates' validation records key on theirs.
run "a_gateway_release_issues_its_certificates" {
  command = apply
  variables {
    environment = "dev"
  }
  plan_options {
    target = [
      module.oxide_periphery.module.resolver[0].aws_acm_certificate.origin,
      module.oxide_periphery.module.resolver[0].aws_acm_certificate.viewer,
    ]
  }
  override_data {
    target = data.aws_ssm_parameters_by_path.release
    values = {
      names  = ["/obsidion/dev/facts/oxide-periphery/dev/release/resolver"]
      values = ["{\"gateway\":{\"deposit_token_addresses\":[\"0x4444444444444444444444444444444444444444\"],\"image_digest\":\"sha256:eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee\",\"name_registry_address\":\"0x1111111111111111111111111111111111111111\",\"operator_address\":\"0x3333333333333333333333333333333333333333\",\"resolver_address\":\"0x2222222222222222222222222222222222222222\"},\"operator_id\":\"op-a\"}"]
    }
  }
  override_resource {
    target = module.oxide_periphery.module.resolver[0].aws_acm_certificate.origin
    values = { arn = "arn:aws:acm:eu-west-2:537528034684:certificate/origin", domain_validation_options = [{ domain_name = "origin-op-a.dev.zk.money", resource_record_name = "_x.origin-op-a.dev.zk.money", resource_record_type = "CNAME", resource_record_value = "_x.acm-validations.aws" }] }
  }
  override_resource {
    target = module.oxide_periphery.module.resolver[0].aws_acm_certificate.viewer
    values = { arn = "arn:aws:acm:us-east-1:537528034684:certificate/viewer", domain_validation_options = [{ domain_name = "op-a.dev.zk.money", resource_record_name = "_x.op-a.dev.zk.money", resource_record_type = "CNAME", resource_record_value = "_x.acm-validations.aws" }] }
  }
}

# A gateway release runs the handover indexer beside the gateway: its function, the log group Lambda writes to and its
# error alarm.
run "a_gateway_release_runs_the_handover_indexer" {
  command = plan
  variables {
    environment = "dev"
  }
  override_data {
    target = data.aws_ssm_parameters_by_path.release
    values = {
      names  = ["/obsidion/dev/facts/oxide-periphery/dev/release/resolver"]
      values = ["{\"gateway\":{\"deposit_token_addresses\":[\"0x4444444444444444444444444444444444444444\"],\"image_digest\":\"sha256:eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee\",\"name_registry_address\":\"0x1111111111111111111111111111111111111111\",\"operator_address\":\"0x3333333333333333333333333333333333333333\",\"resolver_address\":\"0x2222222222222222222222222222222222222222\"},\"operator_id\":\"op-a\"}"]
    }
  }
  assert {
    condition     = endswith(output.resolver.indexer_function_name, "-indexer") && output.resolver.log_groups.indexer == "/aws/lambda/${output.resolver.indexer_function_name}"
    error_message = "The indexer's log group is not the one its function writes to."
  }
  assert {
    condition     = contains(output.resolver.alarm_names, "zkmoney-resolver-dev-op-a-indexer-errors")
    error_message = "The indexer has no error alarm."
  }
}

locals {
  image_uri       = var.gateway == null ? null : "${var.repository.url}@${var.gateway.image_digest}"
  service_version = var.gateway == null ? null : substr(split("@sha256:", local.image_uri)[1], 0, 12)
}

# The gateway reads its keys when an execution starts. It pins their current versions, so a release after a key
# rotation is a new configuration, and every execution of it starts with the new keys.
data "aws_secretsmanager_secret_versions" "gateway_keys" {
  for_each  = var.gateway == null ? toset([]) : toset(["circuit-key", "retired-circuit-keys"])
  secret_id = aws_secretsmanager_secret.resolver[each.key].id
}
locals {
  gateway_key_versions = {
    for slot, secret in data.aws_secretsmanager_secret_versions.gateway_keys :
    slot => one([for version in secret.versions : version.version_id if contains(version.version_stages, "AWSCURRENT")])
  }
}

resource "aws_lambda_function" "gateway" {
  count                          = var.gateway == null ? 0 : 1
  function_name                  = "${local.short}-gateway"
  role                           = aws_iam_role.gateway.arn
  package_type                   = "Image"
  image_uri                      = local.image_uri
  architectures                  = ["x86_64"]
  memory_size                    = var.gateway_memory_mb
  timeout                        = var.gateway_timeout_seconds
  reserved_concurrent_executions = var.gateway_reserved_concurrency
  publish                        = true
  vpc_config {
    subnet_ids         = local.network.service_subnet_ids
    security_group_ids = [aws_security_group.gateway.id]
  }
  environment {
    variables = {
      OTEL_EXPORTER_OTLP_METRICS_ENDPOINT           = var.otel_collector.metrics_endpoint_url
      OTEL_RESOURCE_ATTRIBUTES                      = "service.version=${local.service_version},deployment.environment.name=${var.environment}"
      LOG_JSON                                      = "1"
      OXIDE_RESOLVER_MODE                           = "gateway"
      OXIDE_RESOLVER_OPERATOR_ID                    = var.operator_id
      OXIDE_RESOLVER_HTTP_HOST                      = "0.0.0.0"
      OXIDE_RESOLVER_PROXY_KIND                     = "cloudfront"
      OXIDE_RESOLVER_NAME_REGISTRY_ADDRESS          = var.gateway.name_registry_address
      OXIDE_RESOLVER_ADDRESS                        = var.gateway.resolver_address
      OXIDE_RESOLVER_OPERATOR_ADDRESS               = var.gateway.operator_address
      OXIDE_RESOLVER_DEPOSIT_TOKENS                 = join(",", var.gateway.deposit_token_addresses)
      OXIDE_RESOLVER_DB_SCHEMA                      = var.db_schema
      OXIDE_RESOLVER_RATE_REQUESTS_PER_HOUR         = tostring(var.requests_per_hour)
      OXIDE_RESOLVER_PROVER_THREADS                 = tostring(var.gateway_prover_threads)
      OXIDE_RESOLVER_PRIVATE_KEY_SECRET_ID          = local.secret_arns["circuit-key"]
      OXIDE_RESOLVER_RETIRED_KEYS_SECRET_ID         = local.secret_arns["retired-circuit-keys"]
      OXIDE_RESOLVER_PRIVATE_KEY_SECRET_VERSION_ID  = local.gateway_key_versions["circuit-key"]
      OXIDE_RESOLVER_RETIRED_KEYS_SECRET_VERSION_ID = local.gateway_key_versions["retired-circuit-keys"]
      OXIDE_RESOLVER_DB_URL_SECRET_ID               = local.secret_arns["db-url"]
      OXIDE_RESOLVER_REDIS_URL_SECRET_ID            = local.secret_arns["valkey-url"]
      OXIDE_RESOLVER_L1_RPC_URL_SECRET_ID           = local.secret_arns["l1-rpc-url"]
    }
  }
  # A gateway that leaves the configuration must be removed on purpose, not by a lost release record.
  lifecycle {
    prevent_destroy = true
    precondition {
      condition     = alltrue([for version in values(local.gateway_key_versions) : version != null])
      error_message = "circuit-key and retired-circuit-keys need a current value; seed_aws_params writes them."
    }
  }
}
resource "aws_lambda_alias" "gateway" {
  count            = var.gateway == null ? 0 : 1
  name             = "live"
  function_name    = aws_lambda_function.gateway[0].function_name
  function_version = aws_lambda_function.gateway[0].version
}
resource "aws_lambda_provisioned_concurrency_config" "gateway" {
  count                             = var.gateway != null && var.gateway_provisioned_concurrency > 0 ? 1 : 0
  function_name                     = aws_lambda_alias.gateway[0].function_name
  qualifier                         = aws_lambda_alias.gateway[0].name
  provisioned_concurrent_executions = var.gateway_provisioned_concurrency
}

resource "terraform_data" "input_guardrails" {
  count = var.gateway == null ? 0 : 1
  input = local.network.vpc_id
  lifecycle {
    precondition {
      condition     = var.gateway_provisioned_concurrency <= var.gateway_reserved_concurrency
      error_message = "The gateway provisioned concurrency must be at most its reserved concurrency."
    }
    precondition {
      condition     = var.gateway_timeout_seconds * 1000 < var.api_integration_timeout_ms
      error_message = "The gateway timeout must be shorter than the HTTP API integration timeout."
    }
    precondition {
      condition = alltrue([
        for address in [var.gateway.name_registry_address, var.gateway.resolver_address] :
        can(regex("^0x[0-9a-fA-F]{40}$", address))
      ])
      error_message = "L1 addresses must be 20-byte hex."
    }
  }
}

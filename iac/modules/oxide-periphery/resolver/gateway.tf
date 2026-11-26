locals {
  image_uri       = var.gateway == null ? null : "${var.repository.url}@${var.gateway.image_digest}"
  service_version = var.gateway == null ? null : substr(split("@sha256:", local.image_uri)[1], 0, 12)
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
      OTEL_EXPORTER_OTLP_METRICS_ENDPOINT   = var.otel_collector.metrics_endpoint_url
      OTEL_RESOURCE_ATTRIBUTES              = "service.version=${local.service_version},deployment.environment.name=${var.environment}"
      LOG_JSON                              = "1"
      OXIDE_RESOLVER_MODE                   = "gateway"
      OXIDE_RESOLVER_OPERATOR_ID            = var.operator_id
      OXIDE_RESOLVER_HTTP_HOST              = "0.0.0.0"
      OXIDE_RESOLVER_PROXY_KIND             = "cloudfront"
      OXIDE_RESOLVER_NAME_REGISTRY_ADDRESS  = var.gateway.name_registry_address
      OXIDE_RESOLVER_ADDRESS                = var.gateway.resolver_address
      OXIDE_RESOLVER_SIPA_FACTORY_ADDRESS   = var.gateway.sipa_factory_address
      OXIDE_RESOLVER_DEPOSIT_TOKENS         = join(",", var.gateway.deposit_token_addresses)
      OXIDE_RESOLVER_DB_SCHEMA              = var.db_schema
      OXIDE_RESOLVER_RATE_REQUESTS_PER_HOUR = tostring(var.requests_per_hour)
      OXIDE_RESOLVER_PROVER_THREADS         = tostring(var.gateway_prover_threads)
      OXIDE_RESOLVER_PRIVATE_KEY_SECRET_ID  = local.secret_arns["circuit-key"]
      OXIDE_RESOLVER_DB_URL_SECRET_ID       = local.secret_arns["db-url"]
      OXIDE_RESOLVER_REDIS_URL_SECRET_ID    = local.secret_arns["valkey-url"]
      OXIDE_RESOLVER_L1_RPC_URL_SECRET_ID   = local.secret_arns["l1-rpc-url"]
    }
  }
  # A gateway that leaves the configuration must be removed on purpose, not by a lost release record.
  lifecycle { prevent_destroy = true }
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
        for address in [var.gateway.name_registry_address, var.gateway.resolver_address, var.gateway.sipa_factory_address] :
        can(regex("^0x[0-9a-fA-F]{40}$", address))
      ])
      error_message = "L1 addresses must be 20-byte hex."
    }
  }
}

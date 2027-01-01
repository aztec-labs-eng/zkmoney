# ---------- Relay readings ----------

# The telemetry registry of the vendored Oxide defines no relay metrics, so the observer logs each reading of its relay
# check, and these filters make a metric of each. relay_readings.json gives the dimensions of each reading, and the
# observer's tests check it against what the observer logs.
locals {
  relay_readings  = jsondecode(file("${path.module}/relay_readings.json"))
  relay_namespace = "Oxide/L1Observer"
  relay_metrics   = { for reading, _ in local.relay_readings : reading => "${local.name}-${replace(reading, "_", "-")}" }

  # A Metrics Insights query and a dashboard search over one reading. Each takes its statistic through format().
  relay_queries = {
    for reading, dims in local.relay_readings :
    reading => "SELECT %s(\"${local.relay_metrics[reading]}\") FROM SCHEMA(\"${local.relay_namespace}\", ${join(", ", formatlist("\"%s\"", dims))})"
  }
  relay_searches = {
    for reading, dims in local.relay_readings :
    reading => "SEARCH('{${local.relay_namespace},${join(",", formatlist("\"%s\"", dims))}} MetricName=\"${local.relay_metrics[reading]}\"', '%s', 300)"
  }
}

resource "aws_cloudwatch_log_metric_filter" "relay_reading" {
  for_each = local.relay_metrics

  name           = each.value
  log_group_name = aws_cloudwatch_log_group.this.name
  pattern        = "{ ($.event = \"relay_reading\") && ($.reading = \"${each.key}\") }"

  metric_transformation {
    name       = each.value
    namespace  = local.relay_namespace
    value      = "$.value"
    dimensions = { for dim in local.relay_readings[each.key] : dim => "$.${dim}" }
  }
}

output "app_monitor_id" {
  value = aws_cloudformation_stack.rum.outputs["AppMonitorId"]
}

output "app_monitor_name" {
  value = aws_cloudformation_stack.rum.outputs["AppMonitorName"]
}

output "identity_pool_id" {
  value = aws_cognito_identity_pool.rum.id
}

output "region" {
  value = data.aws_region.current.region
}

output "source_map_bucket" {
  value = aws_s3_bucket.source_maps.id
}

output "source_map_bucket_arn" {
  value = aws_s3_bucket.source_maps.arn
}

output "client_config" {
  description = "Public values needed by the CloudWatch RUM browser client."
  value = {
    app_monitor_id      = aws_cloudformation_stack.rum.outputs["AppMonitorId"]
    identity_pool_id    = aws_cognito_identity_pool.rum.id
    region              = data.aws_region.current.region
    session_sample_rate = var.session_sample_rate
  }
}

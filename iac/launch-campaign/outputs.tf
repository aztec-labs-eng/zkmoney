output "bucket_name" {
  description = "Set OG_IMAGE_BUCKET to this on the Vercel project."
  value       = aws_s3_bucket.og_images.bucket
}

output "bucket_region" {
  description = "Set OG_IMAGE_S3_REGION to this on the Vercel project."
  value       = var.aws_region
}

output "public_base_url" {
  description = "What the app derives when OG_IMAGE_PUBLIC_BASE_URL is unset; set that env only to front the bucket with something else (e.g. CloudFront)."
  value       = "https://${aws_s3_bucket.og_images.bucket}.s3.${var.aws_region}.amazonaws.com"
}

output "writer_user_name" {
  description = "IAM user whose access key feeds OG_IMAGE_S3_ACCESS_KEY_ID / OG_IMAGE_S3_SECRET_ACCESS_KEY (create the key out-of-band)."
  value       = aws_iam_user.og_writer.name
}

output "push_queue_url" {
  description = "Set PUSH_SQS_QUEUE_URL to this (and PUSH_SQS_REGION to the bucket_region output)."
  value       = aws_sqs_queue.push.url
}

output "push_user_name" {
  description = "IAM user whose access key feeds PUSH_SQS_ACCESS_KEY_ID / PUSH_SQS_SECRET_ACCESS_KEY (create the key out-of-band)."
  value       = aws_iam_user.push.name
}

output "push_lambda_name" {
  description = "The serverless queue consumer; set its env (DATABASE_URL, VAPID_*) out-of-band via update-function-configuration."
  value       = aws_lambda_function.push_worker.function_name
}

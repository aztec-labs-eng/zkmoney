variable "environment_id" { type = string }
variable "console_task_role_arn" { type = string }
variable "reader_parameter_arn" { type = string }
variable "kms_key_arn" { type = string }

resource "aws_iam_role" "reader" {
  name               = "cloud-console-${var.environment_id}-reader"
  assume_role_policy = jsonencode({ Version = "2012-10-17", Statement = [{ Effect = "Allow", Principal = { AWS = var.console_task_role_arn }, Action = "sts:AssumeRole" }] })
}
resource "aws_iam_role_policy" "reader" {
  name = "cloud-console-${var.environment_id}-reader"
  role = aws_iam_role.reader.name
  policy = jsonencode({ Version = "2012-10-17", Statement = [
    { Effect = "Allow", Action = "ssm:GetParameter", Resource = var.reader_parameter_arn },
    { Effect = "Allow", Action = "kms:Decrypt", Resource = var.kms_key_arn, Condition = { StringLike = { "kms:ViaService" = "ssm.*.amazonaws.com" }, StringEquals = { "kms:EncryptionContext:PARAMETER_ARN" = var.reader_parameter_arn } } }
  ] })
}
output "role_arn" { value = aws_iam_role.reader.arn }

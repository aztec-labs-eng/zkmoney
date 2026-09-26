# Mocked: no AWS credentials or calls. Account ids are AWS documentation examples.

mock_provider "aws" {
  override_data {
    target = data.aws_caller_identity.current
    values = { account_id = "111122223333" }
  }

  override_data {
    target = data.aws_region.current
    values = { region = "eu-west-2" }
  }

  mock_resource "aws_iam_role" {
    defaults = { arn = "arn:aws:iam::111122223333:role/obsidion-staging-cloud-console-reader" }
  }

  mock_resource "aws_kms_key" {
    defaults = {
      arn    = "arn:aws:kms:eu-west-2:111122223333:key/00000000-0000-0000-0000-000000000000"
      key_id = "00000000-0000-0000-0000-000000000000"
    }
  }
}

variables {
  name_prefix               = "obsidion-staging"
  console_task_role_arn     = "arn:aws:iam::444455556666:role/cloud-console-api-task"
  parameter_name            = "/cloud-console-reader/staging/error-reports"
  console_environment_id    = "staging"
  console_environment_label = "zk.money staging"
  report_environment        = "staging"
}

run "reader_access_is_exact" {
  command = apply

  variables {
    parameter_arn = "arn:aws:ssm:eu-west-2:111122223333:parameter/cloud-console-reader/staging/error-reports"
    role_arn      = "arn:aws:iam::111122223333:role/obsidion-staging-cloud-console-reader"
    key_arn       = "arn:aws:kms:eu-west-2:111122223333:key/00000000-0000-0000-0000-000000000000"
  }

  assert {
    condition     = aws_iam_role.reader.name == "obsidion-staging-cloud-console-reader"
    error_message = "The reader role name is derived from name_prefix."
  }

  assert {
    condition = jsondecode(aws_iam_role.reader.assume_role_policy).Statement == [{
      Effect    = "Allow"
      Principal = { AWS = "arn:aws:iam::444455556666:role/cloud-console-api-task" }
      Action    = "sts:AssumeRole"
    }]
    error_message = "Only the exact console task role can assume the reader role."
  }

  assert {
    condition = jsondecode(aws_iam_role_policy.reader.policy).Statement == [
      {
        Sid      = "ReadCredential"
        Effect   = "Allow"
        Action   = "ssm:GetParameter"
        Resource = var.parameter_arn
      },
      {
        Sid      = "DecryptCredential"
        Effect   = "Allow"
        Action   = "kms:Decrypt"
        Resource = var.key_arn
        Condition = { StringEquals = {
          "kms:ViaService"                      = "ssm.eu-west-2.amazonaws.com"
          "kms:EncryptionContext:PARAMETER_ARN" = var.parameter_arn
        } }
      },
    ]
    error_message = "The reader role reads and decrypts one parameter only."
  }

  assert {
    condition = [
      for statement in jsondecode(aws_kms_key.reader.policy).Statement : statement
      if statement.Sid == "ReaderDecryptThroughSsm"
      ] == [{
        Sid       = "ReaderDecryptThroughSsm"
        Effect    = "Allow"
        Principal = { AWS = var.role_arn }
        Action    = "kms:Decrypt"
        Resource  = "*"
        Condition = { StringEquals = {
          "kms:ViaService"                      = "ssm.eu-west-2.amazonaws.com"
          "kms:EncryptionContext:PARAMETER_ARN" = var.parameter_arn
        } }
    }]
    error_message = "The key lets the reader role decrypt through SSM for the one parameter."
  }

  assert {
    condition = [
      for statement in jsondecode(aws_kms_key.reader.policy).Statement : statement
      if statement.Sid == "AccountWriteCredentialThroughSsm"
      ] == [{
        Sid       = "AccountWriteCredentialThroughSsm"
        Effect    = "Allow"
        Principal = { AWS = "arn:aws:iam::111122223333:root" }
        Action    = ["kms:Encrypt", "kms:GenerateDataKey"]
        Resource  = "*"
        Condition = { StringEquals = {
          "kms:ViaService"                      = "ssm.eu-west-2.amazonaws.com"
          "kms:EncryptionContext:PARAMETER_ARN" = var.parameter_arn
        } }
    }]
    error_message = "Account principals can encrypt only through SSM for the one parameter."
  }

  assert {
    condition = alltrue([
      for statement in jsondecode(aws_kms_key.reader.policy).Statement :
      length(setintersection(toset(flatten([statement.Action])), [
        "kms:*", "kms:Decrypt", "kms:ReEncrypt*", "kms:ReEncryptFrom", "kms:ReEncryptTo", "kms:CreateGrant",
      ])) == 0
      if statement.Sid != "ReaderDecryptThroughSsm"
    ])
    error_message = "No key policy statement except the reader's allows decryption, re-encryption or grants."
  }

  assert {
    condition     = length(jsondecode(aws_kms_key.reader.policy).Statement) == 3
    error_message = "The key policy has exactly the administration, write and reader statements."
  }

  assert {
    condition     = aws_kms_key.reader.enable_key_rotation && aws_kms_alias.reader.name == "alias/obsidion-staging-cloud-console-reader"
    error_message = "The key rotates and has the tier alias."
  }

  assert {
    condition = output.registry_entry == {
      id                = "staging"
      label             = "zk.money staging"
      reportEnvironment = "staging"
      region            = "eu-west-2"
      parameter         = "/cloud-console-reader/staging/error-reports"
      roleArn           = var.role_arn
    }
    error_message = "The registry entry carries the provider-owned fields."
  }

  assert {
    condition     = output.parameter_arn == var.parameter_arn
    error_message = "The parameter ARN is built from the account, region and exact name."
  }
}

run "rejects_account_principal" {
  command = plan

  variables {
    console_task_role_arn = "arn:aws:iam::444455556666:root"
  }

  expect_failures = [var.console_task_role_arn]
}

run "rejects_wildcard_principal" {
  command = plan

  variables {
    console_task_role_arn = "arn:aws:iam::444455556666:role/*"
  }

  expect_failures = [var.console_task_role_arn]
}

run "rejects_obsidion_namespace" {
  command = plan

  variables {
    parameter_name = "/obsidion/staging/cloud-console-reader/credential"
  }

  expect_failures = [var.parameter_name]
}

run "rejects_rotation_lock_prefix" {
  command = plan

  variables {
    parameter_name = "/cloud-console-reader-rotation-lock"
  }

  expect_failures = [var.parameter_name]
}

run "rejects_rotation_lock_namespace" {
  command = plan

  variables {
    parameter_name = "/cloud-console-reader-rotation-lock/cloud-console-error-report-reader-staging"
  }

  expect_failures = [var.parameter_name]
}

run "rejects_relative_parameter" {
  command = plan

  variables {
    parameter_name = "cloud-console-reader/staging/error-reports"
  }

  expect_failures = [var.parameter_name]
}

run "rejects_trailing_slash" {
  command = plan

  variables {
    parameter_name = "/cloud-console-reader/staging/"
  }

  expect_failures = [var.parameter_name]
}

run "rejects_reserved_aws_prefix" {
  command = plan

  variables {
    parameter_name = "/AWS/cloud-console-reader"
  }

  expect_failures = [var.parameter_name]
}

run "rejects_reserved_ssm_prefix" {
  command = plan

  variables {
    parameter_name = "/ssm-reader/staging"
  }

  expect_failures = [var.parameter_name]
}

run "rejects_invalid_environment_id" {
  command = plan

  variables {
    console_environment_id = "Staging"
  }

  expect_failures = [var.console_environment_id]
}

run "rejects_tier_name_as_report_environment" {
  command = plan

  variables {
    report_environment = "prod"
  }

  expect_failures = [var.report_environment]
}

data "aws_caller_identity" "ci_cache" {}

locals {
  ci_cache_bucket_name = "obsidion-ci-cache-${data.aws_caller_identity.ci_cache.account_id}-${var.aws_region}"
  ci_cache_bucket_arn  = "arn:aws:s3:::${local.ci_cache_bucket_name}"
  ci_cache_prefix      = "v1"
}

resource "aws_s3_bucket" "ci_cache" {
  bucket = local.ci_cache_bucket_name
  tags   = { component = "ci-cache" }
}

resource "aws_s3_bucket_public_access_block" "ci_cache" {
  bucket                  = aws_s3_bucket.ci_cache.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_ownership_controls" "ci_cache" {
  bucket = aws_s3_bucket.ci_cache.id
  rule { object_ownership = "BucketOwnerEnforced" }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "ci_cache" {
  bucket = aws_s3_bucket.ci_cache.id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

resource "aws_s3_bucket_lifecycle_configuration" "ci_cache" {
  bucket = aws_s3_bucket.ci_cache.id

  rule {
    id     = "expire-results"
    status = "Enabled"
    filter { prefix = "${local.ci_cache_prefix}/results/" }
    expiration { days = 14 }
  }

  rule {
    id     = "expire-artifacts"
    status = "Enabled"
    filter { prefix = "${local.ci_cache_prefix}/artifacts/" }
    expiration { days = 14 }
  }

  rule {
    id     = "abort-incomplete-uploads"
    status = "Enabled"
    filter { prefix = "${local.ci_cache_prefix}/" }
    abort_incomplete_multipart_upload { days_after_initiation = 1 }
  }
}

data "aws_iam_policy_document" "ci_cache_bucket" {
  statement {
    sid       = "RequireTls"
    effect    = "Deny"
    actions   = ["s3:*"]
    resources = [local.ci_cache_bucket_arn, "${local.ci_cache_bucket_arn}/*"]
    principals {
      type        = "*"
      identifiers = ["*"]
    }
    condition {
      test     = "Bool"
      variable = "aws:SecureTransport"
      values   = ["false"]
    }
  }
}

resource "aws_s3_bucket_policy" "ci_cache" {
  bucket = aws_s3_bucket.ci_cache.id
  policy = data.aws_iam_policy_document.ci_cache_bucket.json
}

data "aws_iam_policy_document" "ci_cache_reader" {
  statement {
    sid       = "ListCacheBucket"
    actions   = ["s3:ListBucket"]
    resources = [local.ci_cache_bucket_arn]
  }
  statement {
    sid       = "ReadCacheObjects"
    actions   = ["s3:GetObject"]
    resources = ["${local.ci_cache_bucket_arn}/${local.ci_cache_prefix}/*"]
  }
}

data "aws_iam_policy_document" "ci_cache_writer" {
  source_policy_documents = [data.aws_iam_policy_document.ci_cache_reader.json]
  statement {
    sid       = "WriteCacheObjects"
    actions   = ["s3:PutObject", "s3:AbortMultipartUpload"]
    resources = ["${local.ci_cache_bucket_arn}/${local.ci_cache_prefix}/*"]
  }
}

module "ci_cache_reader" {
  source = "../../modules/lib/github-oidc-role"

  env                        = "ci-cache-reader"
  role_name                  = "github-actions-ci-cache-reader"
  repo                       = var.github_repo
  allowed_refs               = ["pull_request", "refs/heads/*"]
  create_oidc_provider       = false
  existing_oidc_provider_arn = aws_iam_openid_connect_provider.github.arn
  inline_policy_json         = data.aws_iam_policy_document.ci_cache_reader.json
  tags                       = { component = "ci-cache", githubRepo = var.github_repo }
}

module "ci_cache_writer" {
  source = "../../modules/lib/github-oidc-role"

  env                        = "ci-cache-writer"
  role_name                  = "github-actions-ci-cache-writer"
  repo                       = var.github_repo
  allowed_refs               = ["refs/heads/main", "refs/heads/next", "refs/heads/alpha"]
  create_oidc_provider       = false
  existing_oidc_provider_arn = aws_iam_openid_connect_provider.github.arn
  inline_policy_json         = data.aws_iam_policy_document.ci_cache_writer.json
  tags                       = { component = "ci-cache", githubRepo = var.github_repo }
}

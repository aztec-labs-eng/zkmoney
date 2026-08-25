# ─── Global Noir build cache ─────────────────────────────────────────────────
# Content-addressed store for compiled Noir packages and the nargo dependency
# seed, backing .github/scripts/noir-cache.mjs and nargo-seed.mjs.
#
# GitHub's cache is scoped to a branch, so the same key is stored once per ref —
# measured at 3.79 GB of duplication against the repo's 10 GB ceiling, which is
# what evicts the contract artifacts. Here one object serves every branch,
# because the key IS the hash of the package's source closure.
#
# Two pools, and the split is enforced in IAM rather than by convention:
#
#   trusted/  written only from refs/heads/next; the only pool deploys read
#   pr/       written from pull requests; deploys are explicitly denied it
#
# Objects are immutable per key. No CI role may delete: expiry is the lifecycle
# rule's job, so a compromised job cannot evict a warm pool to force rebuilds.

locals {
  noir_cache_bucket = "${local.name_prefix}-noir-cache"
}

resource "aws_s3_bucket" "noir_cache" {
  bucket = local.noir_cache_bucket
  tags   = { githubRepo = var.github_repo }
}

resource "aws_s3_bucket_public_access_block" "noir_cache" {
  bucket                  = aws_s3_bucket.noir_cache.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_server_side_encryption_configuration" "noir_cache" {
  bucket = aws_s3_bucket.noir_cache.id
  rule {
    apply_server_side_encryption_by_default { sse_algorithm = "AES256" }
  }
}

# Deliberately unversioned: every key is a content hash, so a second write of the
# same key carries identical bytes and there is no earlier version worth keeping.
resource "aws_s3_bucket_lifecycle_configuration" "noir_cache" {
  bucket = aws_s3_bucket.noir_cache.id

  # A PR's own compilations are worth keeping only while the PR is open; the
  # branch that merges rewrites them under trusted/.
  rule {
    id     = "expire-pr-pool"
    status = "Enabled"
    filter { prefix = "pr/" }
    expiration { days = 14 }
  }

  # Long, because `save` skips a key that already exists: a package nobody has
  # touched is never rewritten, and a short TTL would evict exactly the objects
  # with the best hit rate. Expiry costs one rebuild, which then re-warms it.
  rule {
    id     = "expire-trusted-pool"
    status = "Enabled"
    filter { prefix = "trusted/" }
    expiration { days = 180 }
  }

  rule {
    id     = "abort-incomplete-uploads"
    status = "Enabled"
    filter {}
    abort_incomplete_multipart_upload { days_after_initiation = 3 }
  }
}

# ─── Role A: the only writer of trusted/ ─────────────────────────────────────
data "aws_iam_policy_document" "noir_cache_write" {
  statement {
    sid       = "ReadWriteTrusted"
    actions   = ["s3:GetObject", "s3:PutObject"]
    resources = ["${aws_s3_bucket.noir_cache.arn}/trusted/*"]
  }

  statement {
    sid       = "ListTrusted"
    actions   = ["s3:ListBucket"]
    resources = [aws_s3_bucket.noir_cache.arn]
    condition {
      test     = "StringLike"
      variable = "s3:prefix"
      values   = ["trusted/*"]
    }
  }

  # Expiry belongs to the lifecycle rules. Without this a compromised job could
  # empty the warm pool.
  statement {
    sid       = "NoDeletes"
    effect    = "Deny"
    actions   = ["s3:DeleteObject", "s3:DeleteObjectVersion"]
    resources = ["${aws_s3_bucket.noir_cache.arn}/*"]
  }
}

module "noir_cache_write" {
  source = "../../modules/lib/github-oidc-role"

  env       = local.env
  role_name = "github-actions-noir-cache-write-staging"
  repo      = var.github_repo

  # next only. Not main: main is fast-forwarded from next, so anything main
  # would publish was already published here, and a tag build has no business
  # writing compiler inputs.
  allowed_refs = ["refs/heads/next"]

  create_oidc_provider       = false
  existing_oidc_provider_arn = local.oidc_provider_arn

  inline_policy_json = data.aws_iam_policy_document.noir_cache_write.json

  tags = { githubRepo = var.github_repo }
}

# ─── Role B: pull requests — read trusted/, write only pr/ ───────────────────
data "aws_iam_policy_document" "noir_cache_pr" {
  statement {
    sid       = "ReadTrusted"
    actions   = ["s3:GetObject"]
    resources = ["${aws_s3_bucket.noir_cache.arn}/trusted/*"]
  }

  statement {
    sid       = "ReadWriteOwnPool"
    actions   = ["s3:GetObject", "s3:PutObject"]
    resources = ["${aws_s3_bucket.noir_cache.arn}/pr/*"]
  }

  statement {
    sid       = "ListBothPools"
    actions   = ["s3:ListBucket"]
    resources = [aws_s3_bucket.noir_cache.arn]
    condition {
      test     = "StringLike"
      variable = "s3:prefix"
      values   = ["trusted/*", "pr/*"]
    }
  }

  # The Allow above already stops at pr/; this keeps it stopped if that
  # statement is ever widened.
  statement {
    sid       = "NeverWriteTrusted"
    effect    = "Deny"
    actions   = ["s3:PutObject"]
    resources = ["${aws_s3_bucket.noir_cache.arn}/trusted/*"]
  }

  statement {
    sid       = "NoDeletes"
    effect    = "Deny"
    actions   = ["s3:DeleteObject", "s3:DeleteObjectVersion"]
    resources = ["${aws_s3_bucket.noir_cache.arn}/*"]
  }
}

module "noir_cache_pr" {
  source = "../../modules/lib/github-oidc-role"

  env       = local.env
  role_name = "github-actions-noir-cache-pr-staging"
  repo      = var.github_repo

  # Forking is off repo- and org-wide, so the bare subject is the whole PR set.
  allowed_refs = ["pull_request"]

  create_oidc_provider       = false
  existing_oidc_provider_arn = local.oidc_provider_arn

  inline_policy_json = data.aws_iam_policy_document.noir_cache_pr.json

  tags = { githubRepo = var.github_repo }
}

# ─── Role C: deploys and releases — trusted/ only, read-only ─────────────────
data "aws_iam_policy_document" "noir_cache_read" {
  statement {
    sid       = "ReadTrusted"
    actions   = ["s3:GetObject"]
    resources = ["${aws_s3_bucket.noir_cache.arn}/trusted/*"]
  }

  statement {
    sid       = "ListTrusted"
    actions   = ["s3:ListBucket"]
    resources = [aws_s3_bucket.noir_cache.arn]
    condition {
      test     = "StringLike"
      variable = "s3:prefix"
      values   = ["trusted/*"]
    }
  }

  # The non-negotiable invariant: nothing a pull request compiled can reach a
  # deploy. Denied outright rather than merely unlisted.
  statement {
    sid       = "NeverReadPrPool"
    effect    = "Deny"
    actions   = ["s3:GetObject"]
    resources = ["${aws_s3_bucket.noir_cache.arn}/pr/*"]
  }
}

module "noir_cache_read" {
  source = "../../modules/lib/github-oidc-role"

  env       = local.env
  role_name = "github-actions-noir-cache-read-staging"
  repo      = var.github_repo

  # Deploy and release entry points. environment:* covers the approved deploy
  # jobs; refs/heads/main covers the release fast-forward.
  allowed_refs = [
    "refs/heads/main",
    "environment:staging",
    "environment:production",
  ]

  create_oidc_provider       = false
  existing_oidc_provider_arn = local.oidc_provider_arn

  inline_policy_json = data.aws_iam_policy_document.noir_cache_read.json

  tags = { githubRepo = var.github_repo }
}

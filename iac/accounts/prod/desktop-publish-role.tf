# The desktop release-publish role: the only writer of the prod desktop download CDN's bucket
# (iac/desktop-deployment as prod). Defined here because every CI OIDC role whose ARN GitHub Actions
# assumes lives in the account roots — the deployment roots define no IAM. Its staging counterpart
# is iac/accounts/nonprod/desktop-publish-role.tf.
#
# Deliberately not the prod admin deploy role: publishing installers runs on `release: published`,
# a far broader trigger than a reviewed tag deploy, so it gets a credential that can do nothing but
# upload under desktop/ and flush the edge.

# S3 bucket ARNs are deterministic from the name, so the bucket living in another root's state costs
# nothing here — same reasoning as accounts/nonprod's address-registry and config-service policies.
data "aws_iam_policy_document" "desktop_publish" {
  # Scoped to the prefix, not the bucket: the role can add release assets and cannot touch anything
  # else that ever lands in this bucket. Overwriting is how desktop/latest/ is refreshed.
  statement {
    sid       = "PutReleaseAssets"
    actions   = ["s3:PutObject"]
    resources = ["arn:aws:s3:::${var.desktop_downloads_bucket_name}/desktop/*"]
  }

  # ListBucket is a bucket-level action (no object ARN), needed for `aws s3 sync` to see what is
  # already published.
  statement {
    sid       = "ListBucket"
    actions   = ["s3:ListBucket"]
    resources = ["arn:aws:s3:::${var.desktop_downloads_bucket_name}"]
  }

  # Only ever the mutable mirror, never desktop/<version>/ — a published installer stays reachable
  # at its versioned URL even if CI is compromised.
  dynamic "statement" {
    for_each = var.desktop_publish_allow_latest_delete ? [1] : []
    content {
      sid       = "PruneLatestMirror"
      actions   = ["s3:DeleteObject"]
      resources = ["arn:aws:s3:::${var.desktop_downloads_bucket_name}/desktop/latest/*"]
    }
  }

  # Flushes the mutable /desktop/latest* pointers so a new release is visible before their TTL
  # expires. Distribution ids are AWS-assigned, so the exact ARN only exists after
  # iac/desktop-deployment's first prod apply — until desktop_downloads_distribution_id is set this stays an
  # account-scoped wildcard (an invalidation is a cache flush, not a data path).
  statement {
    sid     = "InvalidateDownloadCdn"
    actions = ["cloudfront:CreateInvalidation"]
    resources = [
      "arn:aws:cloudfront::${data.aws_caller_identity.current.account_id}:distribution/${coalesce(var.desktop_downloads_distribution_id, "*")}"
    ]
  }
}

module "desktop_publish_oidc" {
  source = "../../modules/lib/github-oidc-role"

  env       = "prod"
  role_name = "github-actions-desktop-publish-prod"
  repo      = var.github_repo

  # Environment subject, never a bare `refs/tags/desktop-v*`: GitHub stamps the environment only
  # after that environment's protection rules pass, so a tag-push job that omits `environment:`
  # cannot assume this role. The publish workflow's job MUST declare
  # `environment: desktop-release`.
  allowed_refs = ["environment:desktop-release"]

  create_oidc_provider       = false
  existing_oidc_provider_arn = local.oidc_provider_arn

  inline_policy_json = data.aws_iam_policy_document.desktop_publish.json

  tags = { githubRepo = var.github_repo, env = "prod" }
}

output "desktop_publish_role_arn" {
  description = "Desktop release-publish role ARN. Set as AWS_DESKTOP_PUBLISH_ROLE on the desktop-release GitHub Environment; the publish workflow assumes it to upload desktop/** and invalidate /desktop/latest*."
  value       = module.desktop_publish_oidc.role_arn
}

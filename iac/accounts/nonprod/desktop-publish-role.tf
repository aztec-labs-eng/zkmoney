# The desktop pre-release-publish role: the only writer of the staging desktop download CDN's bucket
# (iac/desktop-deployment as staging). Defined here because every CI OIDC role whose ARN GitHub
# Actions assumes lives in the account roots — the deployment roots define no IAM. Same shape and
# same `desktop-release` environment subject as its prod counterpart
# (iac/accounts/prod/desktop-publish-role.tf); which of the two the publish workflow assumes is
# decided by the release's `prerelease` flag, not by a second environment.

# S3 bucket ARNs are deterministic from the name, so the bucket living in another root's state costs
# nothing here — same reasoning as the address-registry and config-service policies in oidc.tf.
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

  # Flushes the mutable /desktop/latest* pointers so a new pre-release is visible before their TTL
  # expires. Distribution ids are AWS-assigned, so the exact ARN only exists after
  # iac/desktop-deployment's first staging apply — until desktop_downloads_distribution_id is set
  # this stays an account-scoped wildcard (an invalidation is a cache flush, not a data path).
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

  env       = local.env
  role_name = local.desktop_publish_role_name
  repo      = var.github_repo

  # Environment subject, never a bare `refs/tags/desktop-v*`: GitHub stamps the environment only
  # after that environment's protection rules pass, so a tag-push job that omits `environment:`
  # cannot assume this role. The publish workflow's job MUST declare
  # `environment: desktop-release`.
  allowed_refs = ["environment:desktop-release"]

  create_oidc_provider       = false
  existing_oidc_provider_arn = local.infra_oidc_provider_arn

  inline_policy_json = data.aws_iam_policy_document.desktop_publish.json

  tags = { githubRepo = var.github_repo, env = local.env }
}

output "desktop_publish_role_arn" {
  description = "Desktop pre-release-publish role ARN. Set as AWS_DESKTOP_PUBLISH_ROLE_STAGING on the desktop-release GitHub Environment; the publish workflow assumes it for a release marked pre-release, to upload desktop/** and invalidate /desktop/latest*."
  value       = module.desktop_publish_oidc.role_arn
}

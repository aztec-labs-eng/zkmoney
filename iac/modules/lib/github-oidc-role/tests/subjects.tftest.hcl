# Trust subjects for name-only and immutable GitHub OIDC prefixes. Mocked provider: no AWS calls.

# The role validates its trust policy JSON, so the mocked document must be a JSON object. Assertions read the
# document's configured arguments, which mocking leaves unchanged.
mock_provider "aws" {
  mock_data "aws_iam_policy_document" {
    defaults = { json = "{\"Version\":\"2012-10-17\",\"Statement\":[]}" }
  }
}

variables {
  env                        = "test"
  repo                       = "aztec-labs-eng/obsidion-wallet"
  existing_oidc_provider_arn = "arn:aws:iam::123456789012:oidc-provider/token.actions.githubusercontent.com"
}

run "name_only_prefix_by_default" {
  command = plan

  variables {
    allowed_refs = ["refs/heads/next", "environment:staging", "pull_request", "refs/tags/v*"]
  }

  assert {
    condition = output.subjects == [
      "repo:aztec-labs-eng/obsidion-wallet:ref:refs/heads/next",
      "repo:aztec-labs-eng/obsidion-wallet:environment:staging",
      "repo:aztec-labs-eng/obsidion-wallet:pull_request",
      "repo:aztec-labs-eng/obsidion-wallet:ref:refs/tags/v*",
    ]
    error_message = "Without sub_claim_prefix, subjects must keep the repo:<owner>/<name> form."
  }

  assert {
    condition = one([
      for c in data.aws_iam_policy_document.trust.statement[0].condition : c
      if c.variable == "token.actions.githubusercontent.com:sub"
    ]).test == "StringLike"
    error_message = "Without sub_claim_prefix, the sub condition must stay StringLike."
  }

  assert {
    condition = toset(one([
      for c in data.aws_iam_policy_document.trust.statement[0].condition : c
      if c.variable == "token.actions.githubusercontent.com:sub"
    ]).values) == toset(output.subjects)
    error_message = "The sub condition must list exactly the subjects output."
  }

  assert {
    condition = [
      for c in data.aws_iam_policy_document.trust.statement[0].condition : [c.test, toset(c.values)]
      if c.variable == "token.actions.githubusercontent.com:aud"
    ] == [["StringEquals", toset(["sts.amazonaws.com"])]]
    error_message = "The audience condition must require exactly sts.amazonaws.com."
  }
}

# Values reported by GET /repos/aztec-labs-eng/cloud-console/actions/oidc/customization/sub on 2026-09-24.
run "immutable_prefix_matches_exactly" {
  command = plan

  variables {
    repo             = "aztec-labs-eng/cloud-console"
    sub_claim_prefix = "repo:aztec-labs-eng@278675722/cloud-console@1385837775"
    allowed_refs     = ["environment:cloud-console", "pull_request", "refs/heads/main"]
  }

  assert {
    condition = output.subjects == [
      "repo:aztec-labs-eng@278675722/cloud-console@1385837775:environment:cloud-console",
      "repo:aztec-labs-eng@278675722/cloud-console@1385837775:pull_request",
      "repo:aztec-labs-eng@278675722/cloud-console@1385837775:ref:refs/heads/main",
    ]
    error_message = "An immutable prefix must be used verbatim for every subject."
  }

  assert {
    condition = one([
      for c in data.aws_iam_policy_document.trust.statement[0].condition : c
      if c.variable == "token.actions.githubusercontent.com:sub"
    ]).test == "StringEquals"
    error_message = "A pinned prefix must use StringEquals."
  }

  assert {
    condition = toset(one([
      for c in data.aws_iam_policy_document.trust.statement[0].condition : c
      if c.variable == "token.actions.githubusercontent.com:sub"
    ]).values) == toset(output.subjects)
    error_message = "The sub condition must list exactly the subjects output."
  }
}

run "name_only_prefix_can_be_pinned" {
  command = plan

  variables {
    sub_claim_prefix = "repo:aztec-labs-eng/obsidion-wallet"
    allowed_refs     = ["pull_request"]
  }

  assert {
    condition     = output.subjects == ["repo:aztec-labs-eng/obsidion-wallet:pull_request"]
    error_message = "A reported name-only prefix must produce the name-only subject."
  }

  assert {
    condition = one([
      for c in data.aws_iam_policy_document.trust.statement[0].condition : c
      if c.variable == "token.actions.githubusercontent.com:sub"
    ]).test == "StringEquals"
    error_message = "A pinned prefix must use StringEquals."
  }
}

run "reject_other_owner" {
  command = plan

  variables {
    repo             = "aztec-labs-eng/cloud-console"
    sub_claim_prefix = "repo:other-org@278675722/cloud-console@1385837775"
    allowed_refs     = ["environment:cloud-console"]
  }

  expect_failures = [var.sub_claim_prefix]
}

run "reject_other_repository" {
  command = plan

  variables {
    repo             = "aztec-labs-eng/cloud-console"
    sub_claim_prefix = "repo:aztec-labs-eng@278675722/obsidion-wallet@1385837775"
    allowed_refs     = ["environment:cloud-console"]
  }

  expect_failures = [var.sub_claim_prefix]
}

run "reject_name_only_prefix_for_other_repository" {
  command = plan

  variables {
    sub_claim_prefix = "repo:aztec-labs-eng/cloud-console"
    allowed_refs     = ["pull_request"]
  }

  expect_failures = [var.sub_claim_prefix]
}

run "reject_missing_repository_id" {
  command = plan

  variables {
    repo             = "aztec-labs-eng/cloud-console"
    sub_claim_prefix = "repo:aztec-labs-eng@278675722/cloud-console"
    allowed_refs     = ["environment:cloud-console"]
  }

  expect_failures = [var.sub_claim_prefix]
}

run "reject_zero_id" {
  command = plan

  variables {
    repo             = "aztec-labs-eng/cloud-console"
    sub_claim_prefix = "repo:aztec-labs-eng@0/cloud-console@1385837775"
    allowed_refs     = ["environment:cloud-console"]
  }

  expect_failures = [var.sub_claim_prefix]
}

run "reject_prefix_with_context" {
  command = plan

  variables {
    repo             = "aztec-labs-eng/cloud-console"
    sub_claim_prefix = "repo:aztec-labs-eng@278675722/cloud-console@1385837775:environment:cloud-console"
    allowed_refs     = ["environment:cloud-console"]
  }

  expect_failures = [var.sub_claim_prefix]
}

run "reject_prefix_without_repo_scheme" {
  command = plan

  variables {
    repo             = "aztec-labs-eng/cloud-console"
    sub_claim_prefix = "aztec-labs-eng@278675722/cloud-console@1385837775"
    allowed_refs     = ["environment:cloud-console"]
  }

  expect_failures = [var.sub_claim_prefix]
}

run "reject_star_with_pinned_prefix" {
  command = plan

  variables {
    repo             = "aztec-labs-eng/cloud-console"
    sub_claim_prefix = "repo:aztec-labs-eng@278675722/cloud-console@1385837775"
    allowed_refs     = ["refs/heads/*"]
  }

  expect_failures = [var.allowed_refs]
}

run "reject_question_mark_with_pinned_prefix" {
  command = plan

  variables {
    repo             = "aztec-labs-eng/cloud-console"
    sub_claim_prefix = "repo:aztec-labs-eng@278675722/cloud-console@1385837775"
    allowed_refs     = ["environment:cloud-consol?"]
  }

  expect_failures = [var.allowed_refs]
}

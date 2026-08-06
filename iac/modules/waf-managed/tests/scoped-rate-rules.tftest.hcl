# Exercises the scoped_rate_rules contract: a count rule and a block rule render
# with the intended scope-down + sampling wiring, and every validation branch
# rejects its invalid input.

mock_provider "aws" {}

variables {
  name        = "test-acl"
  description = "scoped-rate-rules fixture"
  scope       = "CLOUDFRONT"
}

run "count_and_block_rules_render" {
  command = plan

  variables {
    sampled_requests_enabled = false
    scoped_rate_rules = [
      {
        name         = "domain-sign"
        priority     = 50
        limit        = 60
        method       = "POST"
        path_pattern = "^/domain/sign/?$"
        action       = "count"
      },
      {
        name                  = "bundler-receipt"
        priority              = 51
        limit                 = 900
        evaluation_window_sec = 60
        method                = "POST"
        path_pattern          = "^/bundler/receipt/?$"
        action                = "block"
      },
    ]
  }

  assert {
    condition     = aws_wafv2_web_acl.this.visibility_config[0].sampled_requests_enabled == false
    error_message = "sampling switch must reach the ACL-level visibility_config"
  }
  assert {
    condition     = alltrue([for r in aws_wafv2_web_acl.this.rule : r.visibility_config[0].sampled_requests_enabled == false])
    error_message = "sampling switch must reach every rule-level visibility_config"
  }
  assert {
    condition     = length([for r in aws_wafv2_web_acl.this.rule : r if r.name == "domain-sign" && length(r.action[0].count) == 1]) == 1
    error_message = "count-action rule must render with a count action"
  }
  assert {
    condition     = length([for r in aws_wafv2_web_acl.this.rule : r if r.name == "bundler-receipt" && length(r.action[0].block) == 1]) == 1
    error_message = "block-action rule must render with a block action"
  }
  assert {
    condition = length([
      for r in aws_wafv2_web_acl.this.rule : r
      if r.name == "bundler-receipt" && r.statement[0].rate_based_statement[0].evaluation_window_sec == 60
    ]) == 1
    error_message = "evaluation_window_sec must reach the rate_based_statement"
  }
  assert {
    condition = length([
      for r in aws_wafv2_web_acl.this.rule : r
      if r.name == "domain-sign" && r.statement[0].rate_based_statement[0].evaluation_window_sec == 300
    ]) == 1
    error_message = "evaluation_window_sec must default to 300"
  }
  assert {
    condition = alltrue([
      for r in aws_wafv2_web_acl.this.rule :
      r.statement[0].rate_based_statement[0].aggregate_key_type == "IP"
      if contains(["domain-sign", "bundler-receipt"], r.name)
    ])
    error_message = "scoped rules must aggregate per IP"
  }
  assert {
    condition = alltrue([
      for r in aws_wafv2_web_acl.this.rule : (
        r.statement[0].rate_based_statement[0].scope_down_statement[0].and_statement[0].statement[0].byte_match_statement[0].positional_constraint == "EXACTLY" &&
        length(r.statement[0].rate_based_statement[0].scope_down_statement[0].and_statement[0].statement[0].byte_match_statement[0].field_to_match[0].method) == 1 &&
        [for t in r.statement[0].rate_based_statement[0].scope_down_statement[0].and_statement[0].statement[0].byte_match_statement[0].text_transformation : t.type] == ["NONE"]
      )
      if contains(["domain-sign", "bundler-receipt"], r.name)
    ])
    error_message = "the first AND operand must be an EXACTLY method match with a single NONE transformation"
  }
  assert {
    condition = length([
      for r in aws_wafv2_web_acl.this.rule : r
      if r.name == "domain-sign" && r.statement[0].rate_based_statement[0].scope_down_statement[0].and_statement[0].statement[0].byte_match_statement[0].search_string == "POST"
    ]) == 1
    error_message = "the method match must carry the rule's method verbatim"
  }
  assert {
    condition = alltrue([
      for r in aws_wafv2_web_acl.this.rule : (
        length(r.statement[0].rate_based_statement[0].scope_down_statement[0].and_statement[0].statement[1].regex_match_statement[0].field_to_match[0].uri_path) == 1 &&
        [for t in sort([for tt in r.statement[0].rate_based_statement[0].scope_down_statement[0].and_statement[0].statement[1].regex_match_statement[0].text_transformation : format("%d-%s", tt.priority, tt.type)]) : t] == ["0-URL_DECODE", "1-LOWERCASE"]
      )
      if contains(["domain-sign", "bundler-receipt"], r.name)
    ])
    error_message = "the second AND operand must match uri_path with URL_DECODE (0) then LOWERCASE (1)"
  }
  assert {
    condition = length([
      for r in aws_wafv2_web_acl.this.rule : r
      if r.name == "domain-sign" && r.statement[0].rate_based_statement[0].scope_down_statement[0].and_statement[0].statement[1].regex_match_statement[0].regex_string == "^/domain/sign/?$"
    ]) == 1
    error_message = "the path regex must carry the rule's pattern verbatim"
  }
}

run "default_consumers_unchanged" {
  command = plan

  assert {
    condition     = aws_wafv2_web_acl.this.visibility_config[0].sampled_requests_enabled == true
    error_message = "defaults must keep sampling on for existing consumers"
  }
  assert {
    condition     = length([for r in aws_wafv2_web_acl.this.rule : r]) == 4
    error_message = "defaults must render only the 3 managed groups + the blanket rule"
  }
}

run "rejects_duplicate_name" {
  command = plan
  variables {
    scoped_rate_rules = [
      { name = "a", priority = 50, limit = 60, method = "POST", path_pattern = "^/a$", action = "count" },
      { name = "a", priority = 51, limit = 60, method = "POST", path_pattern = "^/b$", action = "count" },
    ]
  }
  expect_failures = [var.scoped_rate_rules]
}

run "rejects_duplicate_priority" {
  command = plan
  variables {
    scoped_rate_rules = [
      { name = "a", priority = 50, limit = 60, method = "POST", path_pattern = "^/a$", action = "count" },
      { name = "b", priority = 50, limit = 60, method = "POST", path_pattern = "^/b$", action = "count" },
    ]
  }
  expect_failures = [var.scoped_rate_rules]
}

run "rejects_out_of_band_priority" {
  command = plan
  variables {
    scoped_rate_rules = [
      { name = "a", priority = 100, limit = 60, method = "POST", path_pattern = "^/a$", action = "count" },
    ]
  }
  expect_failures = [var.scoped_rate_rules]
}

run "rejects_limit_below_10" {
  command = plan
  variables {
    scoped_rate_rules = [
      { name = "a", priority = 50, limit = 9, method = "POST", path_pattern = "^/a$", action = "count" },
    ]
  }
  expect_failures = [var.scoped_rate_rules]
}

run "rejects_bad_window" {
  command = plan
  variables {
    scoped_rate_rules = [
      { name = "a", priority = 50, limit = 60, evaluation_window_sec = 90, method = "POST", path_pattern = "^/a$", action = "count" },
    ]
  }
  expect_failures = [var.scoped_rate_rules]
}

run "rejects_bad_method" {
  command = plan
  variables {
    scoped_rate_rules = [
      { name = "a", priority = 50, limit = 60, method = "FETCH", path_pattern = "^/a$", action = "count" },
    ]
  }
  expect_failures = [var.scoped_rate_rules]
}

run "rejects_empty_path" {
  command = plan
  variables {
    scoped_rate_rules = [
      { name = "a", priority = 50, limit = 60, method = "POST", path_pattern = "", action = "count" },
    ]
  }
  expect_failures = [var.scoped_rate_rules]
}

run "rejects_metric_unsafe_name" {
  command = plan
  variables {
    scoped_rate_rules = [
      { name = "bad name!", priority = 50, limit = 60, method = "POST", path_pattern = "^/a$", action = "count" },
    ]
  }
  expect_failures = [var.scoped_rate_rules]
}

run "rejects_overlong_name" {
  command = plan
  variables {
    scoped_rate_rules = [
      { name = join("", [for i in range(13) : "abcdefghij"]), priority = 50, limit = 60, method = "POST", path_pattern = "^/a$", action = "count" },
    ]
  }
  expect_failures = [var.scoped_rate_rules]
}

run "rejects_overlong_metric_name" {
  command = plan
  variables {
    # 125 chars: passes the 128-char rule-name cap, but "test-acl-" + name > 128.
    scoped_rate_rules = [
      { name = join("", [for i in range(25) : "abcde"]), priority = 50, limit = 60, method = "POST", path_pattern = "^/a$", action = "count" },
    ]
  }
  expect_failures = [var.scoped_rate_rules]
}

run "rejects_bad_action" {
  command = plan
  variables {
    scoped_rate_rules = [
      { name = "a", priority = 50, limit = 60, method = "POST", path_pattern = "^/a$", action = "allow" },
    ]
  }
  expect_failures = [var.scoped_rate_rules]
}

run "rejects_ten_rules" {
  command = plan
  variables {
    scoped_rate_rules = [
      { name = "r0", priority = 50, limit = 60, method = "POST", path_pattern = "^/a$", action = "count" },
      { name = "r1", priority = 51, limit = 60, method = "POST", path_pattern = "^/a$", action = "count" },
      { name = "r2", priority = 52, limit = 60, method = "POST", path_pattern = "^/a$", action = "count" },
      { name = "r3", priority = 53, limit = 60, method = "POST", path_pattern = "^/a$", action = "count" },
      { name = "r4", priority = 54, limit = 60, method = "POST", path_pattern = "^/a$", action = "count" },
      { name = "r5", priority = 55, limit = 60, method = "POST", path_pattern = "^/a$", action = "count" },
      { name = "r6", priority = 56, limit = 60, method = "POST", path_pattern = "^/a$", action = "count" },
      { name = "r7", priority = 57, limit = 60, method = "POST", path_pattern = "^/a$", action = "count" },
      { name = "r8", priority = 58, limit = 60, method = "POST", path_pattern = "^/a$", action = "count" },
      { name = "r9", priority = 59, limit = 60, method = "POST", path_pattern = "^/a$", action = "count" },
    ]
  }
  expect_failures = [var.scoped_rate_rules]
}

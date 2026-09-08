# Campaign WAF rollout

Deploy staging first, then dev, then prod when its hostnames are ready. WAF starts in count mode
in every environment; enabling blocking is a separate, explicit environment decision.

## Scope and defaults

One ACL in us-east-1 attaches to the canonical site and optional bare-domain invite distribution.
The shared staging preview distribution, OG CDN and direct API endpoints are unchanged. This is
traffic observation at those two CloudFront entry points, not API-origin lockdown; callers can
still bypass this WAF through the other paths until those paths are separately addressed.

The common, known-bad-input and IP-reputation managed groups are enabled. Anonymous-IP blocking
is off so Tor, VPN and corporate-proxy users remain supported. `SizeRestrictions_BODY` stays in
count mode even after enforcement is enabled, since legitimate eligibility proofs exceed its
body-size ceiling. Other body rules still inspect their supported prefix, not the whole proof.

The rate rule matches `/api/`, `/invite/` and valid bare seven-character invite codes before edge
rewrites. Assets and other navigation do not consume that budget. Its default is approximately
2000 requests per IP over 300 seconds across the attached distributions, not a hard quota.

## Validate and review the plan

Run `.github/scripts/tf-check.sh` for recursive formatting and credential-free validation of all
five roots. Before any live plan/apply, build both Lambda ZIPs as described in the README from
the intended deployment revision: a Terraform apply can overwrite code previously deployed by CI.

With the appropriate environment credentials and initialized roots:

```shell
./iac/scripts/tf.sh staging deployment plan
./iac/scripts/tf.sh staging launch-campaign plan
```

The existing backend-tier WAF should have no planned changes. The campaign plan should create
the ACL, CloudWatch log group and logging configuration, and attach the ACL to the existing site
and invite distributions in place (invite only where enabled). Stop on replacements or unrelated
changes. CI validates this root but does not run its live plan automatically.

The operator needs managed-rule-group describe access and WAF ACL/logging permissions, including
CloudWatch log delivery/resource-policy setup, in addition to the root's existing deploy access.
Keep `waf_count_mode=true` for the initial apply and wait for CloudFront deployment to finish.

## Observe before blocking

Use `waf_web_acl_arn` and `waf_log_group_name` outputs to locate the ACL and its us-east-1 logs.
Logs retain 30 days and redact Authorization, Cookie, the campaign origin header and query
strings. Request sampling is disabled because log redaction does not protect samples. IPs, paths
and other headers remain visible; these logs are not anonymized and access must remain limited.

Count mode overrides each managed rule so evaluation continues through matches. Group-level
Count also prevents newly added AWS rules blocking during observation. Inspect the groups'
`nonTerminatingMatchingRules`, labels and rate-rule matches; a top-level ALLOW action does not
mean that no rule matched. Managed-rule names are discovered during plans, and invalid explicit
exception names fail the plan. Review again after managed-rule inventory changes.

Observe representative traffic for several days. Exercise sign-in, both invite link flavors,
a real large eligibility proof, push subscription and wallet admission from the wallet origin.
Confirm large proofs count `SizeRestrictions_BODY`; tune other false positives individually.

Enable blocking only for the reviewed environment, preserving its other deployment overrides:

```shell
./iac/scripts/tf.sh staging launch-campaign plan -var waf_count_mode=false
./iac/scripts/tf.sh staging launch-campaign apply -var waf_count_mode=false
```

Persist that environment's choice in its deployment configuration before future ordinary applies;
do not flip the shared default. Dev and prod each need their own observation period. Repeat the
smoke checks, confirm large proofs remain accepted, inspect legitimate 403s, and verify a harmless
intentional rule match is blocked before reaching the API.

## Rollback

For WAF false positives, reapply with `waf_count_mode=true` while preserving other environment
overrides, and persist that rollback choice. Wait for propagation and repeat the affected flow.
Review the matching rule before enabling enforcement again. No origin or API route configuration
changes are needed for this WAF-only rollback.

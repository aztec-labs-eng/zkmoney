# Campaign WAF and origin-lockdown rollout

Deploy staging first, then dev, then prod once its hostnames are ready. WAF defaults to count mode in every environment. The application origin check, gateway authorizer and invite-host restriction enforce when their code/configuration is deployed; count mode does not disable them.

## Scope and defaults

One us-east-1 ACL covers the canonical site and optional invite distribution. The shared AWS preview distribution and remaining Vercel dev host can stamp API requests but are outside this WAF attachment; the OG CDN is excluded too. The origin gate authenticates these trusted entry points, not whether they passed WAF. Inventory and review those bypass paths before claiming universal WAF coverage.

Common, known-bad-input and IP-reputation managed rules are enabled; anonymous-IP blocking is off for Tor/VPN/proxy usability. `SizeRestrictions_BODY` stays count-only even after enforcement, allowing large eligibility proofs; other body rules still inspect their supported prefix, not the whole proof. The approximate rate budget is 2000 requests per IP over 300 seconds, shared by the attached distributions. It counts `/api/`, `/invite/` and bare seven-character codes only on the configured invite Host. Main-site bare-code SPA paths do not spend that budget. The invite edge rejects other Host values, including its raw CloudFront hostname and explicit ports, before forwarding to the API.

## Before deploying enforcement

- Verify the wallet's deployed `VITE_CAMPAIGN_URL` points at the campaign site. Inventory direct API callers, including previews, scripts and integrations; migrate unsupported direct callers through the site before enforcement.
- Securely confirm the current stamp agrees between the complete API secret document, CloudFront KVS and every supported Vercel deployment. Listing env variable names proves neither equality nor what an older deployment captured. Do not put values in Terraform variables/state, tickets, logs or shell tracing.
- Inspect recent API access logs and `originTrust` warnings, then exercise actual callers. Absence of warnings is not proof: the old warning ran once per container and only on paths reaching client-address lookup.
- Record deployed Lambda artifacts/code versions, route settings and domain configuration for rollback. Build the intended deployment revision: Terraform can overwrite code previously deployed by CI with local ZIP contents.
- The operator needs existing root deployment permissions, WAF managed-group describe/ACL/logging permissions (including CloudWatch delivery/resource policies), and permission to reset the API Gateway authorizer cache. The new runtime role reads the existing API secret as a whole document; IAM cannot restrict individual JSON keys. Only the two origin keys are selected by the handler.

The application check from the preceding PR activates on code deployment, so this preflight must happen before that PR reaches a deployment branch. Apply this PR's authorizer infrastructure and code-deploy IAM before merging its workflow update. The code deploy skips only a genuine `ResourceNotFoundException`; access denied/network failures stop it. An old role without authorizer read access cannot safely distinguish missing infrastructure from inaccessible infrastructure.

## Validate, plan and apply

From the repo root:

```shell
pnpm --filter @obsidion/launch-campaign-web test
pnpm --filter @obsidion/launch-campaign-web typecheck
pnpm --filter @obsidion/launch-campaign-web build:api-lambda
pnpm --filter @obsidion/launch-campaign-web build:push-lambda
.github/scripts/tf-check.sh
./iac/scripts/tf.sh staging deployment plan
./iac/scripts/tf.sh staging launch-campaign plan
```

Initialize roots first if needed (`tf.sh <env> <root> init`). The API ZIP must contain `index.js`, `authorizer.js`, WASM, migrations and OG assets. `tf-check.sh` checks recursive formatting and validates five roots without reading AWS state; it is not a live campaign plan. CI plans only `iac/deployment`, not this root. The existing backend-tier WAF should have no planned changes. A full campaign rollout creates ACL/logging, authorizer Lambda/role/log group/invoke permission and gateway authorizer; it updates the two distributions, edge functions, default API route, execute-api setting and CI policy in place. Already-applied slices should be unchanged. Stop on replacements or unrelated changes.

After plan review and caller preflight, apply with `waf_count_mode=true`, retaining the environment's other overrides. Wait for CloudFront deployment and all Lambda updates. On greenfield, populate the API secret and edge KVS before smoke tests; the new gate fails closed until configured. Canonical staging CI deploys API, push worker and authorizer code, then invokes the API's migration task. Dev/prod code-only deployments remain operator-driven (`pnpm deploy:backend <env>`); this PR adds no new automatic environment deployments.

## Staging deployment and smoke checks

Exercise site sign-in, path and bare-host invite links, a real large eligibility proof, push subscription, wallet admission from the wallet origin, an AWS PR preview and every supported Vercel dev/legacy deployment. Existing basic-auth/CORS restrictions can independently prevent wallet admission; do not claim that flow passed without testing it from the real caller.

Use the verified custom API host for negative probes; never send a real stamp to an unverified hostname:

```shell
curl -sS -o /dev/null -w '%{http_code}\n' https://api.launch.staging.zk.money/api/eligibility/root
# 401; neither authorizer nor API invoked for this request
curl -sS -o /dev/null -w '%{http_code}\n' -H 'x-campaign-origin-verify:deliberately-wrong' \
  https://api.launch.staging.zk.money/api/eligibility/root
# 403; authorizer may run (or denial is cached), API must not run
```

AWS documents the [identity-source and cached simple-response behavior](https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-lambda-authorizer.html). Correlate gateway request IDs with invocation metrics/logs; do not log headers or authorizer events. `authorizerError` in access logs distinguishes configuration/Secrets Manager failures (500) from rejected stamps. Confirm execute-api returns 403 where a custom domain exists; without one it remains the stamped CloudFront origin. Smoke tests use site URLs, not the `api_endpoint` output (null when disabled).

Also check that a bare-code path on the main site does not consume WAF rate allowance, valid invite-host links work, and the raw invite CloudFront hostname returns 403. Exercise origin-secret rotation before promoting blocking.

## Origin-secret rotation

Both readers accept current `CAMPAIGN_ORIGIN_SECRET` and optional `CAMPAIGN_ORIGIN_SECRET_PREVIOUS`. Generate a new random value (`openssl rand -hex 32`) and use the same trimmed value on all readers/writers. Previous belongs only in the API secret, never in browser variables.

1. In the complete `.env.secrets.<env>` file, set current to the new value and previous to the old value. Run `pnpm secrets:push <env>` in the web package. It replaces the secret document, recycles API/authorizer/worker and waits for configuration updates. Keep the old edge stamp during this step. If any update fails, stop before switching writers.
2. Reset the gateway cache below. From a secure operator client, verify both values return 200 on the origin's `GET /api/eligibility/root`. Then update KVS `origin-secret` using the README's fresh-ETag procedure and update the remaining Vercel environment(s). Redeploy every still-supported Vercel deployment; changing project env does not alter an existing build. Keep previous until propagation and all callers are confirmed.
3. Remove previous from the complete dotenv file and push again. Wait, reset the gateway cache again, and verify current returns 200 while old returns 403. Repeat the public smoke flows.

Reset from the repo root using the intended account and actual region (defaults: dev eu-west-2; staging/prod us-east-1):

```shell
CAMPAIGN_ENV=staging
CAMPAIGN_REGION=us-east-1
CAMPAIGN_API_ID="$(./iac/scripts/tf.sh "$CAMPAIGN_ENV" launch-campaign output -raw api_gateway_id)"
AWS_PROFILE="zkmoney-$CAMPAIGN_ENV" aws apigatewayv2 reset-authorizers-cache \
  --region "$CAMPAIGN_REGION" --api-id "$CAMPAIGN_API_ID" --stage-name '$default'
```

The [reset command](https://docs.aws.amazon.com/cli/latest/reference/apigatewayv2/reset-authorizers-cache.html) clears all authorizer cache entries on the stage. The handler refreshes its secret by age after 60 seconds even on matching stamps; gateway allows and denials live for 300 seconds. Without synchronized recycling/reset, a retired stamp can retain gateway approval for roughly six minutes (updated API middleware still rejects it), or a premature new-stamp denial can last five minutes. Reset after reader updates, not before. A secret/configuration failure throws a sanitized error rather than returning a cacheable denial.

## Observe, then enable blocking

Use `waf_web_acl_arn` and `waf_log_group_name` outputs to locate the ACL and its us-east-1 logs. Logs retain 30 days and redact Authorization, Cookie, the origin stamp and query strings. Sampling is disabled because log redaction does not protect samples. IPs, paths and other headers remain visible: these are not anonymized logs; restrict operator access.

Count mode overrides each managed rule so later matches remain visible; group-level Count also prevents newly introduced rules from blocking during observation. Inspect `ruleGroupList[].nonTerminatingMatchingRules`, labels and rate matches; top-level ALLOW does not mean no rule matched. Rule names are discovered during plans and invalid explicit exceptions fail planning. Review again after managed-rule inventory changes.

Observe representative traffic for several days, exercise all critical flows and tune false positives individually. Confirm large proofs count `SizeRestrictions_BODY` and remain accepted after enforcement. Enable blocking only for the reviewed environment, preserving its other overrides:

```shell
./iac/scripts/tf.sh staging launch-campaign plan -var waf_count_mode=false
./iac/scripts/tf.sh staging launch-campaign apply -var waf_count_mode=false
```

Persist that environment's choice in deployment configuration before future ordinary applies; do not flip the shared default. Dev/prod each need their own observation period. Repeat smoke checks, inspect legitimate 403s and gateway 5xx, and verify an intentional harmless rule match is blocked before reaching the API.

## Rollback

For WAF false positives, reapply and persist `waf_count_mode=true` while retaining other overrides; wait for propagation and repeat affected flows. Keep the origin gate enabled. For a failed rotation while overlap exists, restore the old edge stamp and keep both values accepted while investigating. Emergency revocation requires stopping old writers, removing the old accepted value, pushing/waiting and resetting the gateway cache.

For authorizer code failures, deploy its recorded working ZIP and reset the gateway cache. If the first rollout's origin gate must be removed, restore the old route settings and API artifact together: reverting only the route leaves application enforcement active. Restore endpoint settings if current callers require them, record the temporary protection gap and repeat preflight before retrying. WAF count mode does not undo the invite Host guard; reverting that guard alone would reopen the raw-host rate-limit bypass.

API Gateway still incurs request costs for direct calls. Distinct wrong stamps can invoke the small authorizer up to the existing stage throttle; caching is not complete abuse protection.

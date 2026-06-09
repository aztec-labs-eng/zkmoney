# spa-site

S3 + CloudFront static hosting for the `@obsidion/zk-money-web` stealth-receive
SPA, served at a wildcard subdomain (`{name}.<zone>`). Modeled on
`iac/modules/address-registry`, with a SPA fallback, a security
response-headers policy (HSTS + CSP + X-Frame-Options), and a per-path cache
split.

> **Not yet wired into an env.** This module is unverified by `terraform
> validate`/`plan` in this change (authored without an AWS/terraform
> environment). Wire it per below and run `terraform plan` before apply.

## v1 — dev tier (`*.dev.zk.money`, testnet)

Everything below lives in the **dev account** (no parent-account access needed
for v1). Add to `iac/envs/dev/main.tf`:

```hcl
module "zk_money_web" {
  source         = "../../modules/spa-site"
  bucket_name    = "zk-money-web-${var.dev_zone}"          # e.g. zk-money-web-dev.zk.money
  aliases        = ["*.${var.dev_zone}"]                    # *.dev.zk.money
  acm_certificate_arn = aws_acm_certificate_validation.edge.certificate_arn  # the existing *.dev.zk.money wildcard cert
  gateway_origin = "https://ens.${var.dev_zone}"            # CSP connect-src
  web_acl_arn    = null                                     # dev has no shared CloudFront WAF today; wire module.waf_cloudfront on staging/prod
  tags           = local.tags
}

# Wildcard ALIAS. Explicit service records (ens., addresses., paylink., fees.,
# email., relayer.) are more specific and win, so they keep resolving; only
# unclaimed labels fall through to the SPA.
resource "aws_route53_record" "zk_money_web_wildcard" {
  zone_id = data.aws_route53_zone.dev.zone_id
  name    = "*.${var.dev_zone}"
  type    = "A"
  alias {
    name                   = module.zk_money_web.distribution_domain_name
    zone_id                = module.zk_money_web.distribution_hosted_zone_id
    evaluate_target_health = false
  }
}
```

Reserved-name caveat: a registered tag equal to a service label (`ens`,
`addresses`, `paylink`, `fees`, `email`, `relayer`, `www`, `host`) is shadowed by
the explicit record and is unroutable via the page. Reserve those at tag
registration or document the set (plan: Risks).

## Deploy (build → sync → invalidate)

`index.html` must be `no-store`; hashed assets immutable:

```sh
cd packages/zk-money-web
pnpm build   # emits dist/ (built with the env baked in: VITE_GATEWAY_URL, VITE_NETWORK, VITE_L1_CHAIN_ID, VITE_SIGNER_ADDRESS, VITE_BASE_DOMAIN=dev.zk.money)

aws s3 sync dist/assets "s3://<bucket>/assets" \
  --cache-control "public,max-age=31536000,immutable"
aws s3 cp dist/index.html "s3://<bucket>/index.html" \
  --cache-control "no-store"
aws cloudfront create-invalidation --distribution-id <id> --paths "/index.html"
```

A GitHub Action with an "Ignored Build Step" (only rebuild when
`packages/zk-money-web/**` changes) is the intended CI shape (mirrors the
web-faucet convention; web-faucet uses Vercel, this uses S3+CloudFront).

## Apex / mainnet promotion (deferred)

`{name}.zk.money` (apex) lives in a **separate AWS account**. Promotion needs,
in that account: a `*.zk.money` ACM cert (us-east-1), a wildcard Route53 ALIAS
to this distribution, and the registry publishing the **mainnet** bridge token.
Set `aliases`/`acm_certificate_arn`/`gateway_origin` to the apex/mainnet values.

## Pre-launch gates (plan)

Relayer minimum-sweep floor live; registry publishes the target network's token;
EIP-681 QR validated against MetaMask/Rainbow/Coinbase; all `*.<zone>` services
HTTPS-only before HSTS `includeSubDomains` propagates.

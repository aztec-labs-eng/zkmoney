# apex

The zone apex and `www`: one CloudFront distribution answered by its viewer-request function, plus its certificate and alias records. The zone itself belongs to the account root (`iac/accounts/<env>`). The resources are in [`modules/apex-tier`](../modules/apex-tier).

| | |
| --- | --- |
| Hosts | prod: `zk.money`, `www.zk.money`; staging: `staging.zk.money` (not yet aliased: the wallet distribution still holds it) |
| State | `obsidion-tfstate-<env>` / `iac/envs/<env>/apex/terraform.tfstate` |
| Applied by | A workstation. CI runs `fmt` and `validate` |

## Behavior

`/p`, `/r`, `/connect` and `/pay/<tag>` redirect to the matching wallet page with only `utm_*` parameters kept.

- `serve_site` (staging): everything else is the site in the tier's bucket (`function/apex-site.js`), unknown paths 404, and `/.well-known/assetlinks.json` is answered by the function for the Android apps.
- Otherwise (prod): everything else redirects to the wallet's root, and the origin is a placeholder no request reaches (`function/apex-links.js`, exercised by `node --test iac/modules/apex-tier/function/apex-links.test.mjs`).

The certificate covers every host. Prod's apex validation record is published by the prod tier's `*.zk.money` certificate (`iac/modules/app-tier/dns.tf`), so this root creates only `www`'s.

## Publish the site

`serve_site` tiers publish `apex/bucket` and `apex/distribution-id` facts. Build, then publish:

```sh
pnpm --filter @obsidion/marketing-web build
AWS_PROFILE=zkmoney-<env> .github/scripts/marketing-web-publish.sh <env>
```

A tier without the facts is refused.

## Apply

```sh
cd iac/apex
AWS_PROFILE=zkmoney-<env> terraform init \
  -backend-config=bucket=obsidion-tfstate-<env> \
  -backend-config=key=iac/envs/<env>/apex/terraform.tfstate
AWS_PROFILE=zkmoney-<env> terraform plan -var environment=<env> -out=/tmp/apex.tfplan
AWS_PROFILE=zkmoney-<env> terraform apply /tmp/apex.tfplan
```

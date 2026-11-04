# apex

The zone apex and `www`: one CloudFront distribution answered by its viewer-request function, plus its certificate and alias records. The zone itself belongs to the account root (`iac/accounts/<env>`). The resources are in [`modules/apex-tier`](../modules/apex-tier).

| | |
| --- | --- |
| Hosts | prod: `zk.money`, `www.zk.money`; staging: `staging.zk.money` |
| State | `obsidion-tfstate-<env>` / `iac/envs/<env>/apex/terraform.tfstate` |
| Applied by | A workstation. CI runs `fmt` and `validate` |

## Behavior

`/p`, `/r`, `/connect` and `/pay/<tag>` redirect to the matching wallet page with only `utm_*` parameters kept.

- `serve_site` (staging): everything else is the site in the tier's bucket (`function/apex-site.js`), unknown paths 404, and `/.well-known/assetlinks.json` is answered by the function for the Android apps.
- Otherwise (prod): everything else redirects to the wallet's root, and the origin is a placeholder no request reaches (`function/apex-links.js`, exercised by `node --test iac/modules/apex-tier/function/apex-links.test.mjs`).

The certificate covers every host. A name and its wildcard share one ACM validation record, so the apex's is published by the tier's `*.<zone>` certificate (`iac/modules/app-tier/dns.tf`) and this root creates only the others (prod's `www`). Tearing down the tier's `zkmoney-app` stops this certificate renewing.

## Publish the site

Every tier publishes `apex/bucket` and `apex/distribution-id` facts. Build, then publish (a tier without `serve_site` keeps the site out of view):

```sh
pnpm --filter @obsidion/marketing-web build
AWS_PROFILE=zkmoney-<env> .github/scripts/marketing-web-publish.sh <env>
```

A tier that has not been applied since the bucket was added is refused.

## Apply

```sh
cd iac/apex
AWS_PROFILE=zkmoney-<env> terraform init \
  -backend-config=bucket=obsidion-tfstate-<env> \
  -backend-config=key=iac/envs/<env>/apex/terraform.tfstate
AWS_PROFILE=zkmoney-<env> terraform plan -var environment=<env> -out=/tmp/apex.tfplan
AWS_PROFILE=zkmoney-<env> terraform apply /tmp/apex.tfplan
```

# apex

The zone apex and `www`: one CloudFront distribution answered by its viewer-request function, plus its certificate and alias records. The zone itself belongs to the account root (`iac/accounts/<env>`). The resources are in [`modules/apex-tier`](../modules/apex-tier).

| | |
| --- | --- |
| Hosts | prod: `zk.money`, `www.zk.money` |
| State | `obsidion-tfstate-<env>` / `iac/envs/<env>/apex/terraform.tfstate` |
| Applied by | A workstation. CI runs `fmt` and `validate` |

## Behavior

`/p`, `/r`, `/connect` and `/pay/<tag>` redirect to the matching wallet page with only `utm_*` parameters kept; everything else redirects to the wallet's root. The origin is a placeholder no request reaches. `node --test iac/modules/apex-tier/function/apex-links.test.mjs` exercises the function.

The certificate covers every host. Prod's apex validation record is published by the prod tier's `*.zk.money` certificate (`iac/modules/app-tier/dns.tf`), so this root creates only `www`'s.

## Apply

```sh
cd iac/apex
AWS_PROFILE=zkmoney-prod terraform init \
  -backend-config=bucket=obsidion-tfstate-prod \
  -backend-config=key=iac/envs/prod/apex/terraform.tfstate
AWS_PROFILE=zkmoney-prod terraform plan -var environment=prod -out=/tmp/apex.tfplan
AWS_PROFILE=zkmoney-prod terraform apply /tmp/apex.tfplan
```

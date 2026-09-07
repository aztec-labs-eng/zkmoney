# iac/dns

Per-environment DNS for launch-campaign: the ACM certificates it needs — the API custom domain's (regional, `aws_region`) and the OG CDN's (us-east-1, the only region CloudFront accepts) — plus the CAA records that let ACM issue beneath a Vercel CNAME and the front end's CNAME. Validation records live in the zone, so issuance is hands-off once the zone is delegated. Dev's zone (`dev.zk.money`) is created here because dev has no `iac/accounts` root yet; staging's (`staging.zk.money`) belongs to [`iac/accounts/staging`](../accounts/staging/README.md) and is read by name. The apex `zk.money` zone is `iac/accounts/prod`; prod stays out of this root until its campaign domains are decided.

## Apply

Via the per-env wrapper (`iac/scripts/tf.sh`: per-env `TF_DATA_DIR`, backend injection, `-var environment`, `AWS_PROFILE` defaulting; see the launch-campaign README):

```shell
./iac/scripts/tf.sh <env> dns init   # once per environment
./iac/scripts/tf.sh <env> dns apply
```

Staging: apply `iac/accounts/staging` first — it owns the zone this root looks up.

Certificate validation completes on its own for a delegated zone. For a **fresh, undelegated zone** (dev's bootstrap went this way) the apply **blocks on certificate validation until the zone is delegated**; while it waits, fetch the name servers in a second terminal:

```shell
aws route53 get-hosted-zone \
  --id "$(aws route53 list-hosted-zones-by-name --dns-name <env>.zk.money \
      --query 'HostedZones[0].Id' --output text)" \
  --query 'DelegationSet.NameServers'
```

and create an NS record set named `<env>.zk.money` in the parent `zk.money` zone (prod account) with those four values. Within a few minutes ACM sees the validation CNAME resolve and the apply completes on its own. If the apply times out first (75 minute default), re-running it resumes the wait; nothing is rolled back.

## Wiring the launch-campaign API domain

With the certificates applied, a plain apply of `iac/launch-campaign` picks everything up (the domains are its per-env defaults, and it looks up the issued certificates and the zone by name):

```shell
./iac/scripts/tf.sh <env> launch-campaign apply
```

That creates the API Gateway domain, the API mapping, and the Route 53 alias records for `api.launch.<env>.zk.money` and the CDN, so no manual CNAME step remains. Then update `CAMPAIGN_API_ORIGIN` on the Vercel project to `https://api.launch.<env>.zk.money` and rebuild + redeploy the front end (the rewrite target is baked at `vercel build` time).

## The front-end domain

`launch.<env>.zk.money` is a CNAME to Vercel (`launch_web_vercel_target`, default `cname.vercel-dns.com`; override it if the Vercel dashboard shows a project-specific target). DNS alone doesn't serve anything: add the domain to the `launch-campaign-web` Vercel project too, and point it at the wanted deployment (dev: `vercel alias set <deploy-url> launch.dev.zk.money`; staging: attach the domain to the `staging` custom environment so `next` deploys land on it). Vercel provisions the TLS certificate once both sides are in place.

Campaign records belong here. Anything else in `staging.zk.money` — `download.staging.zk.money` included — belongs in `iac/accounts/staging/dns.tf`; don't hand-edit the console.

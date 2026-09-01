# iac/dns

Route 53 zone for a campaign environment plus the ACM certificates launch-campaign needs: the API custom domain's (regional, `aws_region`) and the OG CDN's (us-east-1, the only region CloudFront accepts). Validation records live in the zone, so issuance is hands-off once the zone is delegated. Environments: `dev.zk.money` (created here) and `staging.zk.money` (pre-dates Terraform, adopted via import below). The apex `zk.money` zone stays unmanaged until prod's campaign domains are decided.

## Apply

Via the per-env wrapper (`iac/scripts/tf.sh`: per-env `TF_DATA_DIR`, backend injection, `-var environment`, `AWS_PROFILE` defaulting; see the launch-campaign README):

```shell
./iac/scripts/tf.sh <env> dns init   # once per environment
./iac/scripts/tf.sh <env> dns apply
```

**Staging first-time only**: the zone already exists (created manually at tier bootstrap and already delegated), so adopt it before the first apply:

```shell
TF_VAR_launch_api_domain="" TF_VAR_launch_cdn_domain="" \
  ./iac/scripts/tf.sh staging dns import aws_route53_zone.env \
  "$(AWS_PROFILE=zkmoney-staging aws route53 list-hosted-zones-by-name \
      --dns-name staging.zk.money --query 'HostedZones[0].Id' --output text | sed 's|/hostedzone/||')"
```

The empty domain overrides matter: `terraform import` evaluates the whole config but cannot handle the not-yet-created certificates' unknown validation-record keys, so the certs sit out the import and the next plain `apply` creates them normally.

Certificate validation completes on its own for a delegated zone. For a **fresh, undelegated zone** (dev's bootstrap went this way) the apply **blocks on certificate validation until the zone is delegated**; while it waits, fetch the name servers in a second terminal:

```shell
aws route53 get-hosted-zone \
  --id "$(aws route53 list-hosted-zones-by-name --dns-name <env>.zk.money \
      --query 'HostedZones[0].Id' --output text)" \
  --query 'DelegationSet.NameServers'
```

and create an NS record set named `<env>.zk.money` in the parent `zk.money` zone (prod account) with those four values. Within a few minutes ACM sees the validation CNAME resolve and the apply completes on its own. If the apply times out first (75 minute default), re-running it resumes the wait; nothing is rolled back.

## Wiring the launch-campaign API domain

With the zone applied, a plain apply of `iac/launch-campaign` picks everything up (the domains are its per-env defaults, and it looks up the issued certificates and this zone by name):

```shell
./iac/scripts/tf.sh <env> launch-campaign apply
```

That creates the API Gateway domain, the API mapping, and the Route 53 alias records for `api.launch.<env>.zk.money` and the CDN, so no manual CNAME step remains. Then update `CAMPAIGN_API_ORIGIN` on the Vercel project to `https://api.launch.<env>.zk.money` and rebuild + redeploy the front end (the rewrite target is baked at `vercel build` time).

## The front-end domain

`launch.<env>.zk.money` is a CNAME to Vercel (`launch_web_vercel_target`, default `cname.vercel-dns.com`; override it if the Vercel dashboard shows a project-specific target). DNS alone doesn't serve anything: add the domain to the `launch-campaign-web` Vercel project too, and point it at the wanted deployment (dev: `vercel alias set <deploy-url> launch.dev.zk.money`; staging: attach the domain to the `staging` custom environment so `next` deploys land on it). Vercel provisions the TLS certificate once both sides are in place.

`download.staging.zk.money` is the same shape for the `desktop-download-web` project (`download_web_vercel_target`, a project-specific target): attach the domain to that project's `staging` custom environment so `next` deploys land on it. Staging only — the project has no dev deployment. The specific record wins over the `*.staging.zk.money` preview wildcard the backend tier writes into the same zone. A custom domain doesn't lift Vercel's SSO gate; to make the page open without a Vercel account, also relax deployment protection for the `staging` custom environment.

Any other records for these environments belong in this zone too; add them here rather than hand-editing the console.

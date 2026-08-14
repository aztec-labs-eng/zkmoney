# iac/dns

Route 53 zone for a campaign environment plus the ACM certificates launch-campaign needs: the API custom domain's (regional, `aws_region`) and the OG CDN's (us-east-1, the only region CloudFront accepts). Validation records live in the zone, so issuance is hands-off once the zone is delegated. Dev only for now: `dev.zk.money` in the zk.money Dev account. The `staging.zk.money` and apex `zk.money` zones pre-date Terraform and stay unmanaged in their accounts.

## Apply

```shell
cd iac/dns
terraform init \
  -backend-config=bucket=<tfstate-bucket-in-that-account> \
  -backend-config=key=iac/envs/dev/dns/terraform.tfstate
terraform apply -var environment=dev
```

The apply creates the zone and certificate quickly, then **blocks on certificate validation until the zone is delegated**. While it waits, fetch the name servers in a second terminal:

```shell
aws route53 get-hosted-zone \
  --id "$(aws route53 list-hosted-zones-by-name --dns-name dev.zk.money \
      --query 'HostedZones[0].Id' --output text)" \
  --query 'DelegationSet.NameServers'
```

Create an NS record set named `dev.zk.money` in the parent `zk.money` zone (prod account) with those four values. Within a few minutes ACM sees the validation CNAME resolve and the apply completes on its own. If the apply times out first (75 minute default), re-running it resumes the wait; nothing is rolled back.

## Wiring the launch-campaign API domain

With the zone applied, a plain dev apply of `iac/launch-campaign` picks everything up (the domain is its per-env default, and it looks up the issued certificate and this zone by name):

```shell
cd ../launch-campaign
terraform apply -var environment=dev
```

That creates the API Gateway domain, the API mapping, and the Route 53 alias record for `api.launch.dev.zk.money`, so no manual CNAME step remains. Then update `CAMPAIGN_API_ORIGIN` on the Vercel project to `https://api.launch.dev.zk.money` and rebuild + redeploy the front end (the rewrite target is baked at `vercel build` time).

## The front-end domain

`launch.dev.zk.money` is a CNAME to Vercel (`launch_web_vercel_target`, default `cname.vercel-dns.com`; override it if the Vercel dashboard shows a project-specific target). DNS alone doesn't serve anything: add the domain to the `launch-campaign-web` Vercel project too, and point it at the wanted deployment (`vercel alias set <deploy-url> launch.dev.zk.money`). Vercel provisions the TLS certificate once both sides are in place.

Any other dev records belong in this zone too; add them here rather than hand-editing the console.

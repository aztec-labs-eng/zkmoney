# ohttp-standin-relay

The wallet's OHTTP stand-in relay: payjoin's open-source [`ohttp-relay`](https://crates.io/crates/ohttp-relay) `0.0.11`, built from this directory's [`Dockerfile`](Dockerfile) without its tunnel features, as one Fargate service behind an ALB. Users reach it only while a deploy picks it in place of the independent relay ([emergency path](../../../docs/services.md#ohttp-emergency-path)). Whoever runs its account sees client IP addresses, so the wallet shows privacy as degraded while it is in use.

It is meant for an AWS account of its own, apart from every tier's, so the people who run the gateway do not also hold the relay's logs and network. `enabled` defaults to false, and every tier leaves it off; `certificate_arn` and `image` are needed only when it is on.

## What it holds

| Rule | Where |
| --- | --- |
| Forwards only to `gateway_origin` (`/.well-known/ohttp-gateway`) | The relay's `GATEWAY_ORIGIN`; the WAF allows only `POST` and `OPTIONS` on `/`, since a `POST` to another path names another gateway for the relay to probe and reach |
| No `GET` or `CONNECT` tunnels | Built with `--no-default-features --features futures,rustls` (0.0.11 does not compile with no features at all), and the WAF rule above |
| Body cap: a `POST` declares a `Content-Length` under 5,000,000 bytes | WAF `BodyCap`. The wallet pads requests to 4 MiB at most; the gateway caps each target lower |
| Timeout | ALB idle timeout (`idle_timeout_seconds`, 60 s). The relay's call to the gateway ends when the gateway's own edge does (60 s) |
| Per-IP rate | WAF `PerIpRate`, `rate_limit_per_ip_per_5min` (30,000, about 100 RPS): the relay is the one hop that sees client IPs, so one IP cannot spend the gateway's shared budget |
| No client IP kept | No ALB access logs; `RUST_LOG=warn`; 7-day log retention |
| A fixed egress address | One NAT whose Elastic IP (`egress_ip`) is allocated even while `enabled = false`, so it is known before any emergency. Unlike the rest of the repo, which allocates nothing while off, this keeps an idle public IPv4 (a few dollars a month): the gateway's WAF blocks every relay outside `ohttp_gateway_relay_egress_cidrs` once that list is set |

## What is missing

The repository has no root for an account outside the three tiers, so nothing calls this module yet. Before it can run:

- an AWS account, its Terraform state bucket and a root (provider, `-var environment`) that calls this module with `enabled = false` for every tier;
- a host name (for example `relay.<zone>`) delegated to that account, with an ACM certificate there (`certificate_arn`), pointed at `alb_dns_name`;
- `egress_ip` as `<ip>/32` in every tier's `ohttp_gateway_relay_egress_cidrs`, applied with the first apply of this module, not during an emergency;
- an ECR repository in that account (the root can call `lib/ecr-repo`) and a pipeline that builds the `Dockerfile` and pushes it; `image` takes the pushed digest;
- the stand-in in the profile's committed pin, `packages/config-client/ohttp/<profileId>.json`, as `{ "name": "standin", "url": "https://relay.<zone>/", "independent": false }`, released before any emergency, since a build honors only a stand-in it pins;
- an owner and on-call for the account, and a canary through the relay.

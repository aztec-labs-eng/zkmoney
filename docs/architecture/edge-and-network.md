---
title: Edge and network
---

# Edge and network

Every public hostname, the path a request takes to reach code, the wallet's OHTTP path and what stays outside it, and the private network behind it. Use this page when you debug a 4xx or 5xx at the edge, add a hostname, change a security rule, or ask who can see a wallet's IP address.

## Hostnames

Every name is a Route 53 alias to a CloudFront distribution. The app tier creates its records only while `publish_dns = true` (the default).

| Host (prod) | dev | staging | Serves | Origin | WAF |
| --- | --- | --- | --- | --- | --- |
| `wallet.zk.money` | `wallet.dev.zk.money` | `wallet.staging.zk.money` | Web wallet | S3, plus `/svc/*` to the proxy Lambda | `obsidion-<env>-web-wallet` |
| `account.zk.money` | `account.dev.zk.money` | `account.staging.zk.money` | account-service | ALB, then ECS port 5060 | `obsidion-<env>-cloudfront` |
| `api.zk.money` | `api.dev.zk.money` | `api.staging.zk.money` | zkmoney-api | ALB, then ECS port 5070 | `obsidion-<env>-cloudfront` |
| `gateway.zk.money` | `gateway.dev.zk.money` | `gateway.staging.zk.money` | ohttp-gateway, when `enable_ohttp_gateway` is set | ALB, then ECS port 5080 | `obsidion-<env>-ohttp-gateway` |
| `cdn.zk.money` | `cdn.dev.zk.money` | `cdn.staging.zk.money` | Config profiles | S3 | none |
| `auth.zk.money` | none | none | Production WebAuthn related-origins document | Private S3; hosting in `iac/static-sites`, files published separately | none |
| `addresses.zk.money` | `addresses.dev.zk.money` | `addresses.staging.zk.money` | Frozen address files | S3 | none |
| `*.zk.money` | none | none | Tag redirect to `wallet.zk.money/pay/<tag>`; `launch.` and `invite.` redirect to the wallet, carrying an invite as `?invite=`. `utm_*` parameters ride every redirect | CloudFront Function only | none |
| none | none | `wallet-pr-<n>.staging.zk.money` | Wallet PR previews on staging's backend | S3 `previews/` | none |
| none | none | `wallet-pr-<n>.preview.zk.money` | Wallet PR previews on **prod's** backend, hosted in the staging account | S3, plus `/svc/*` to staging's proxy Lambda | `obsidion-staging-web-wallet-prod-previews` |

More specific records win over a wildcard, so `wallet.`, `api.` and the others never land on a wildcard distribution.

Hosts outside AWS: `docs.zk.money` is a Vercel CNAME in [`iac/accounts/prod/dns.tf`](../../iac/accounts/prod/dns.tf).

## A backend API request

`account.<zone>` and `api.<zone>` share one path. Each layer has one job.

```mermaid
sequenceDiagram
  participant B as Browser
  participant CF as CloudFront
  participant W as WAF obsidion-env-cloudfront
  participant ALB as ALB, public subnets
  participant T as ECS task, private subnet
  participant DB as RDS Postgres

  B->>CF: HTTPS account.zone/domain/sign
  CF->>W: Evaluate rules
  Note over W: Geo block on prod, managed rules, 5000 req per 5 min per IP
  W-->>CF: Allow
  Note over CF: No caching. Forwards only whitelisted headers. Adds x-origin-verify on dev and prod
  CF->>ALB: HTTPS to the ALB DNS name
  Note over ALB: Security group admits only CloudFront origin IPs
  ALB->>T: Host rule account.zone, plus x-origin-verify match on dev and prod
  T->>DB: SQL on port 5432
  T-->>B: Response back through ALB and CloudFront
```

| Layer | Rule | Where |
| --- | --- | --- |
| CloudFront | `TTL = 0`. Origin read timeout 30 s (account-service on prod: 120 s) | `iac/modules/app-tier/account-service.tf`, `zkmoney-api.tf` |
| CloudFront headers | account: `Host`, `Authorization`, `Origin`, `x-obsidion-bootstrap-signature`, `x-obsidion-proxy-token`, `x-obsidion-viewer-ip`. api: `Host`, `Authorization`, `Origin`, `User-Agent`, `x-metrics-key`, `x-viewer-geo`, `x-obsidion-viewer-ip` | same |
| WAF | Allow the tier's own NAT IPs first, then geo rules, AWS managed rule groups, then 5000 requests per 5 min per IP | `iac/modules/app-tier/waf.tf` |
| ALB security group | TCP 443 from the `com.amazonaws.global.cloudfront.origin-facing` prefix list only | `iac/modules/app-tier/modules/core/alb.tf` |
| ALB listener | Host rules: priority 140 `account.<zone>`, 160 `api.<zone>`. Anything else gets a fixed 404. Idle timeout 60 s (prod 180 s) | `iac/modules/lib/ecs-service/main.tf` |
| Origin lock | `x-origin-verify` secret header required on dev and prod. Staging relies on the prefix list alone | `iac/zkmoney-app/environment.tf` (`origin_verify_enabled`) |

> [!IMPORTANT]
> The CloudFront origin-request policy is a whitelist. A new header that the service reads must be added to `forward_headers`, or CloudFront strips it and the service sees a 401 or wrong data.

## A wallet request

The wallet distribution has two behaviors: static files from S3, and `/svc/*` to a proxy Lambda that adds server-side API keys.

```mermaid
flowchart LR
  b["Browser"] --> cf["CloudFront wallet.zone<br/>WAF obsidion-env-web-wallet"]
  cf --> fn{"viewer-request function"}
  fn -->|"basic-auth key set<br/>and no credentials"| deny["401"]
  fn -->|"static path"| s3[("S3 obsidion-env-web-wallet")]
  fn -->|"/svc/*"| lambda["svc proxy Lambda<br/>in private subnets"]
  lambda -->|"/svc/usage/*, via NAT"| api["api.zone, zkmoney-api"]
  lambda -->|"/svc/predicate/*"| pred["api.predicate.io"]
```

| Step | Behavior |
| --- | --- |
| Viewer-request function | Applies the basic-auth gate when the KVS key `basic-auth` exists. Rewrites extension-less paths to `index.html`. Stamps `x-obsidion-viewer-ip` on `/svc/*`. |
| Always public | `POST /svc/usage/events`, `POST /svc/usage/error-reports` on the wallet alias; `GET` of `/link`, `/request`, `/og.png`, `/favicon.png`, and the Home Screen app's `/manifest.webmanifest`, `/apple-touch-icon.png`, `/icon-192.png`, `/icon-512.png` and `/startup/<width>x<height>.png` |
| Static files | S3 through Origin Access Control. Every response gets COOP `same-origin` and COEP `require-corp` (needed for threaded proving) |
| `/svc/*` | No caching. CloudFront adds its own `x-origin-verify` header; the Lambda rejects requests without it. POST only. |
| Proxy routes | From SSM `/obsidion/<env>/web-wallet/PROXY_ROUTES`, cached 5 min. Prod: `usage` to `https://api.zk.money/v1/usage`, `predicate` to `https://api.predicate.io` |
| Trust | The Lambda runs in the VPC, so its traffic leaves through the tier NAT. The backend WAF allows those NAT IPs before any rate rule. |

Full serving rules: [Web wallet hosting](../../iac/docs/web-wallet-hosting.md#serving-contract).

## A pinned wallet request (OHTTP)

A build that pins OHTTP ([pins and keys](../../iac/docs/services.md#ohttp-gateway-keys)) sends these as RFC 9458 Oblivious HTTP requests: the default node, the default L1 RPC, the account service, Predicate, the SIPA and ENS CCIP-reads, and the ether.fi check's Optimism read. The relay is a third party's: it sees the client's IP address and only ciphertext. The gateway is ours: it sees the plaintext and only the relay's address. The wallet trusts that the two do not collude ([TA-4](../conventions/trust-assumptions.md#ta-4-the-ohttp-relay-and-gateway-do-not-collude)). A build with no pin sends every request direct. No tier pins one yet.

```mermaid
sequenceDiagram
  participant B as Browser or Desktop
  participant R as Relay, third party
  participant CF as CloudFront gateway.zone
  participant G as ohttp-gateway task
  participant T as Target

  B->>R: POST message/ohttp-req, sealed to the pinned key
  Note over R: Sees the client IP, the size and the time, not the target
  R->>CF: POST /gateway from the relay egress
  Note over CF: WAF obsidion-env-ohttp-gateway admits relay egress ranges and four routes, one rate for every caller
  CF->>G: ALB host rule gateway.zone, x-origin-verify
  G->>G: Open, check the origin, method, path and JSON-RPC calls against TARGETS
  G->>T: Plaintext request through the NAT, with the injected API key
  T-->>G: Answer
  G-->>B: Sealed and padded message/ohttp-res, back through CloudFront and the relay
```

The wallet never falls back to a direct request: while the relay is down, every relayed request fails with `ohttp.relayUnreachable`. The client is `createOhttpFetch` in `packages/front-core/src/ohttp`, the codec is `packages/ohttp`, and the gateway is `packages/backend/ohttp-gateway` ([runbook](../../iac/docs/services.md#ohttp-gateway)).

## Egress outside OHTTP

What a pinned wallet still sends outside the relay, and who sees its IP address. `e2e/preflight/ohttp-egress.privacy.ts` in the web wallet fails on a request this table does not list.

| Flow | Who sees the IP address | Why |
| --- | --- | --- |
| The bundle and the config profile, from `wallet.` and `cdn.` | Us | Whoever serves the bundle sees the address |
| The Oxide manifest the profile points to | Oxide | Accepted |
| The Oxide enclave | Oxide | `oxide-client` calls the global fetch |
| The CRS download before a first proof (`crs.aztec-cdn.foundation`, `crs.aztec-labs.com`) | Aztec | bb.js calls the global fetch |
| The v5 archive node and the profile's retired rollup nodes, and v5's L1 reads | Their operator, and the profile's L1 RPC provider | Dialed directly, with the archive node's own key |
| The ether.fi check's mainnet read on a testnet build (`ethereum-rpc.publicnode.com`) | PublicNode | A testnet gateway has no mainnet target |
| The domain eligibility leaves (`/domain/eligibility/leaves`, about 11 MB) | Us, at the account service | Above the gateway's response cap |
| XMTP and its message history server, Google sign-in for email paylinks, swap quote APIs, and the wallet-connection libraries (RainbowKit, WalletConnect's AppKit and telemetry, and their ENS lookups) | Each provider | Accepted |
| Usage events and error reports, `/svc/usage` | Us | Usage events need consent |
| A node, L1 RPC, old-network node or enclave set in Settings | That endpoint | Direct by design ([custom endpoints](../web-wallet/custom-endpoints.md#the-private-relay)) |

Off-chain ENS gateways outside our `ensDomain` are not gateway targets, so resolving such a name fails on a pinned build.

## Edge security layers

| Control | Where it applies | How to change it |
| --- | --- | --- |
| WAF managed rules and per-IP rate limits | Wallet, account, api, prod-backed previews | `iac/modules/app-tier/waf.tf` |
| Geo blocking (CU, GB, IR, KP, parts of UA, US-NY) | Blocks on prod; counts on dev and staging | `iac/modules/lib/geo-policy` |
| Basic-auth curtain | Wallet and previews when the KVS key exists | Write or delete the KVS key, see [Operations](../../iac/docs/operations.md#open-or-close-the-basic-auth-gate) |
| Origin lock | ALB: prefix list on every tier, plus header on dev and prod. svc proxy: header on every tier | Rotate by tainting the `random_password` |
| Relay egress allow-list and a rate for all callers together | The OHTTP gateway | `ohttp_gateway_relay_egress_cidrs`, `ohttp_gateway_rate_limit_per_5min`, `ohttp_gateway_waf_count_mode` in `iac/modules/app-tier` |

Distributions without a WAF: `cdn.`, `addresses.`, the tag redirect, and staging's `wallet-pr-<n>` previews.

## Private network

Each tier has one VPC, `10.0.0.0/16`, across two availability zones.

```mermaid
flowchart TB
  internet["Internet via CloudFront"]
  subgraph vpc["VPC 10.0.0.0/16"]
    subgraph pub["Public subnets 10.0.0.0/24, 10.0.1.0/24"]
      alb["ALB"]
      nat["NAT gateway<br/>1 on dev and staging, 2 on prod"]
    end
    subgraph priv["Private subnets 10.0.10.0/24, 10.0.11.0/24"]
      tasks["ECS tasks<br/>account-service, zkmoney-api"]
      proxy["svc proxy Lambda"]
      rds[("RDS Postgres 16")]
      bastion["Bastion<br/>SSM only, no ingress"]
    end
  end
  internet --> alb
  alb -->|"any port"| tasks
  tasks -->|"5432"| rds
  bastion -->|"5432"| rds
  tasks --> nat
  proxy --> nat
  bastion --> nat
  nat --> out["Internet: L1 RPC, Aztec node, PostHog, Predicate"]
```

| Security group | Allows in | From |
| --- | --- | --- |
| `obsidion-<env>-alb-*` | TCP 443 | CloudFront origin-facing prefix list |
| `obsidion-<env>-tasks-*` | All TCP | ALB security group, and itself |
| `obsidion-<env>-rds-*` | TCP 5432 | Tasks and bastion security groups |
| `obsidion-<env>-bastion-*` | nothing | (reach it with SSM Session Manager) |
| `obsidion-<env>-svc-proxy` | nothing | (egress only) |

Other facts:

- A free S3 gateway endpoint is attached to every route table. There are no interface endpoints, so ECR, SSM and logs traffic goes through NAT.
- Services get database credentials at runtime from SSM (`/obsidion/<env>/<service>/DATABASE_URL`), not from the task definition.
- Operators reach RDS only through the bastion. See [Open a database tunnel](../../iac/docs/operations.md#open-a-database-tunnel).

## Certificates and DNS ownership

| What | Where it is created |
| --- | --- |
| Hosted zones and DNSSEC | Account roots: [`iac/accounts/*`](../../iac/README.md#terraform-roots) |
| `*.<zone>` certificate for the ALB (`eu-west-2`) and CloudFront (`us-east-1`) | `iac/modules/app-tier/dns.tf` |
| Service records (`wallet.`, `account.`, `api.`, `cdn.`, `addresses.`, wildcards) | `iac/modules/app-tier`, gated by `publish_dns` |

`zk.money` delegates `staging`, `preview` and `oxide` with NS records in `iac/accounts/prod/dns.tf`. The `dev` delegation is not in Terraform.

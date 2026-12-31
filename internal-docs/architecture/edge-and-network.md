---
title: Edge and network
---

# Edge and network

Every public hostname, the path a request takes to reach code, and the private network behind it. Use this page when you debug a 4xx or 5xx at the edge, add a hostname, or change a security rule.

## Hostnames

Every name is a Route 53 alias to a CloudFront distribution. The app tier creates its records only while `publish_dns = true` (the default).

| Host (prod) | dev | staging | Serves | Origin | WAF |
| --- | --- | --- | --- | --- | --- |
| `wallet.zk.money` | `wallet.dev.zk.money` | `wallet.staging.zk.money` | Web wallet | S3, plus `/svc/*` to the proxy Lambda | `obsidion-<env>-web-wallet` |
| `account.zk.money` | `account.dev.zk.money` | `account.staging.zk.money` | account-service | ALB, then ECS port 5060 | `obsidion-<env>-cloudfront` |
| `api.zk.money` | `api.dev.zk.money` | `api.staging.zk.money` | zkmoney-api | ALB, then ECS port 5070 | `obsidion-<env>-cloudfront` |
| `cdn.zk.money` | `cdn.dev.zk.money` | `cdn.staging.zk.money` | Config profiles | S3 | none |
| `zk.money`, `www.zk.money` | `dev.zk.money` | `staging.zk.money` | Marketing site (not on dev), short links, and the app association files | Private S3, plus the apex's CloudFront Function; hosting and alias records in `iac/websites` | none |
| `download.zk.money`, `docs.zk.money` | none | `download.staging.zk.money`, `docs.staging.zk.money` | Desktop download page and product docs | Private S3; hosting and CNAMEs in `iac/websites`, files published separately | none |
| `auth.zk.money` | none | none | Production WebAuthn related-origins document | Private S3; hosting and CNAME in `iac/websites`, files published separately | none |
| none | `flows.dev.zk.money` | none | Internal flow docs, behind a password | Private S3, plus a CloudFront Function; hosting and CNAME in `iac/websites`, files published separately | none |
| `addresses.zk.money` | `addresses.dev.zk.money` | `addresses.staging.zk.money` | Frozen address files | S3 | none |
| `*.zk.money` | none | none | Tag redirect to `wallet.zk.money/pay/<tag>`; `launch.` and `invite.` redirect to the wallet, carrying an invite as `?invite=`. `utm_*` parameters ride every redirect | CloudFront Function only | none |
| none | `wallet-pr-<n>.dev.zk.money` | `wallet-pr-<n>.staging.zk.money` | Wallet PR previews on the tier's backend | S3 `previews/` | none |
| none | none | `wallet-pr-<n>.preview.zk.money` | Wallet PR previews on **prod's** backend, hosted in the staging account | S3, plus `/svc/*` to staging's proxy Lambda | `obsidion-staging-web-wallet-prod-previews` |

More specific records win over a wildcard, so `wallet.`, `api.` and the others never land on a wildcard distribution.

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
  lambda -->|"GET /svc/prices/*"| llama["coins.llama.fi"]
```

| Step | Behavior |
| --- | --- |
| Viewer-request function | Applies the basic-auth gate when the KVS key `basic-auth` exists. Rewrites extension-less paths to `index.html`. Stamps `x-obsidion-viewer-ip` on `/svc/*`. |
| Always public | `POST /svc/usage/events`, `POST /svc/usage/error-reports`, `POST /svc/predicate/v2/attestation` and `GET /svc/prices/*` on the wallet alias; `GET` of `/link`, `/request`, `/split`, `/og.png`, `/favicon.png`, and the Home Screen app's `/manifest.webmanifest`, `/apple-touch-icon.png`, `/icon-192.png`, `/icon-512.png` and `/startup/<width>x<height>.png` |
| Static files | S3 through Origin Access Control. Every response gets COOP `same-origin` and COEP `require-corp` (needed for threaded proving) |
| `/svc/*` | No CloudFront caching. CloudFront adds its own `x-origin-verify` header; the Lambda rejects requests without it. POST, and GET on a route that names its GETs, which the Lambda answers from memory for the route's `cacheSeconds`. |
| Proxy routes | From SSM `/obsidion/<env>/web-wallet/PROXY_ROUTES`, cached 5 min. Prod: `usage` to `https://api.zk.money/v1/usage`, `predicate` to `https://api.predicate.io`, `prices` to `https://coins.llama.fi` |
| Trust | The Lambda runs in the VPC, so its traffic leaves through the tier NAT. The backend WAF allows those NAT IPs before any rate rule. |

Full serving rules: [Web wallet hosting](../../iac/docs/web-wallet-hosting.md#serving-contract).

## Edge security layers

| Control | Where it applies | How to change it |
| --- | --- | --- |
| WAF managed rules and per-IP rate limits | Wallet, account, api, prod-backed previews | `iac/modules/app-tier/waf.tf` |
| Geo blocking (CU, GB, IR, KP, parts of UA, US-NY) | Blocks on prod; counts on dev and staging | `iac/modules/lib/geo-policy` |
| Basic-auth curtain | Wallet and previews when the KVS key exists | Write or delete the KVS key, see [Operations](../../iac/docs/operations.md#open-or-close-the-basic-auth-gate) |
| Origin lock | ALB: prefix list on every tier, plus header on dev and prod. svc proxy: header on every tier | Rotate by tainting the `random_password` |

Distributions without a WAF: `cdn.`, `addresses.`, the tag redirect, and the dev and staging `wallet-pr-<n>` previews.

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

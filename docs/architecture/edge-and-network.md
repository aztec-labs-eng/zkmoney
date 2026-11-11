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
| `gateway.zk.money` | `gateway.dev.zk.money` | `gateway.staging.zk.money` | ohttp-gateway, only while `enable_ohttp_gateway` is set (no tier sets it yet) | ALB, then ECS port 5080 | `obsidion-<env>-ohttp-gateway` |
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

A build that pins OHTTP sends each data-plane request as an RFC 9458 Oblivious HTTP request: the default node, the default L1 RPC (except the Oxide and TEE co-signer reads, [below](#egress-outside-ohttp)), the account service, Predicate, and the SIPA and ENS CCIP-reads. The relay belongs to a third party and sees the client's IP address but only ciphertext. The gateway is ours and sees the plaintext but only the relay's address. The wallet trusts that the two do not collude: [TA-4](../conventions/trust-assumptions.md#ta-4-the-ohttp-relay-and-gateway-do-not-collude-and-a-build-gives-every-user-the-same-gateway). A build with no pin sends every request direct; no tier pins one yet. The E2E world runs one pinned build against a mock relay ([sandbox-env](../../packages/tooling/sandbox-env/README.md#mock-ohttp-relay)).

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
  G->>G: Open, check the origin, method and path against TARGETS
  G->>T: Plaintext request through the NAT, with the injected API key
  T-->>G: Answer
  G-->>B: Sealed and padded message/ohttp-res, back through CloudFront and the relay
```

| Piece | What it does | Where |
| --- | --- | --- |
| `createOhttpFetch` | Seals one request, posts it to the relay with no credentials, no referrer and no redirects, and opens the answer. It never retries and never falls back to a direct request; a failure is `ohttp.relayUnreachable`, `ohttp.rejected` or `ohttp.invalidResponse` | `packages/front-core/src/ohttp/ohttpFetch.ts` |
| Composition | The page builds one fetch at boot. The default node and L1 RPC take it while their URL is the default (`RELAYED_KINDS`); the account-service clients, Predicate and CCIP-read always take it. A URL set in Settings goes direct | `packages/web-wallet/src/config/env.ts` (`ohttpFetchOf`, `endpointFetch`) |
| Codec | Known-length Binary HTTP padded to buckets, and HPKE with P-256, HKDF-SHA256 and AES-128-GCM | `packages/ohttp` |
| Gateway | Opens each request, forwards it to an allow-listed target with the node, Alchemy and Predicate keys, seals the answer, and passes only `content-type`, `retry-after` and `x-aztec-*` back. Refusals after opening are sealed. Logs are per-target minute aggregates | [`packages/backend/ohttp-gateway`](../../packages/backend/ohttp-gateway/README.md), `iac/modules/app-tier/ohttp-gateway.tf` |
| Edge | CloudFront forwards only `Host` and `Content-Type` and waits 60 s for the origin. Once `ohttp_gateway_relay_egress_cidrs` is set, the WAF admits only those ranges. It refuses paths other than the gateway's four routes and limits all callers together, since every request comes from a relay | same |
| Canary | Sends a node, an L1 and an account-service read through the relay a wallet picks every five minutes, and alarms when it fails or goes silent | [Canary](../../iac/docs/services.md#canary) |

### Key and relay pinning

Which gateway, which keys and which relays a wallet uses are fixed in its build: `vite build` bakes `packages/config-client/ohttp/<profileId>.json`, and no build reads a live gateway. A pin lists exactly one relay independent of us, the primary, and any stand-in relays we run. The live config profile may only pick one of the build's stand-ins by name; Settings and the notice strip then show privacy as degraded. A pinned build also takes the node, L1 RPC and account-service URLs from the profile it baked, so a live profile cannot tag one user with a URL of its own, and its bake refuses the node and Predicate keys, which the gateway injects. Rotation is a release: [OHTTP gateway keys](../../iac/docs/services.md#ohttp-gateway-keys).

### When the relay is down

The wallet has no direct path. Every relayed request fails with `ohttp.relayUnreachable` and the wallet retries on its own backoff. For a long outage the operator picks the stand-in relay (degraded, since we can see IP addresses there), and as a last resort releases a build with no pin: [OHTTP emergency path](../../iac/docs/services.md#ohttp-emergency-path). The steps to put a tier on OHTTP, and the per-IP controls downstream that must change first, are in [OHTTP rollout](../../iac/docs/services.md#ohttp-rollout).

### Desktop

Desktop's Chrome posts to the relay itself, from the launcher's local origin; there is no forwarder. `pnpm test:chrome` in `packages/web-wallet-desktop` checks that a launcher-served page can post `message/ohttp-req` to a relay that answers CORS with `*` (`scripts/relay-cors-check.js`).

## Egress outside OHTTP

What a pinned wallet still sends outside the relay, and who sees its IP address. `e2e/preflight/ohttp-egress.privacy.ts` in the web wallet records every request off the wallet's origin and every same-origin `/svc/*` request during onboarding, a deposit, a sync and a send. It fails on one this table does not list, on a relay request that is not a sealed `POST`, and when the node, L1 or account service is not reached through the relay.

| Flow | Who sees the IP address | Status |
| --- | --- | --- |
| The bundle and the config profile, from `wallet.` and `cdn.` | Us | Inherent: whoever serves the bundle sees the address |
| The Oxide manifest the profile points to | Oxide | Accepted |
| The Oxide enclave: `oxide-client` calls the global fetch, at the enclave URL or the sandbox's `/svc/enclave` | Oxide | Gap: needs a fetch seam upstream in Oxide, then a gateway target |
| The CRS download before a first proof: bb.js calls the global fetch on `crs.aztec-cdn.foundation` and `crs.aztec-labs.com` | Aztec | Gap: needs a CRS base URL option upstream in bb.js, then a copy on our CDN |
| L1 reads of the Oxide client (the ContractService's `l1RpcUrl`) and of the TEE co-signer (`teeSignerSource`, `fleetSignerConnector`) | The profile's L1 RPC provider | Gap: these clients take no fetch yet. Until they do, the privacy spec allows direct `eth_call` batches to the L1 origin |
| The v5 archive node and the profile's retired rollup nodes | Their operator | Gap: dialed directly, with the archive node's own key |
| The ether.fi check's public RPCs (`ethereum-rpc.publicnode.com`, `optimism-rpc.publicnode.com`) | PublicNode | Gap: not routed |
| The domain eligibility leaves (`/domain/eligibility/leaves`, about 11 MB, fetched by a worker) | Us, at the account service | Above the gateway's response cap. Needs a static copy on the CDN or paging before it can be routed |
| XMTP and its message history server, Google sign-in for email paylinks, swap quote APIs, and the wallet-connection libraries (RainbowKit, WalletConnect's AppKit and telemetry, and their ENS lookups) | Each provider | Accepted |
| Usage events and error reports, `/svc/usage` | Us | Unchanged; usage events need consent |
| A node, L1 RPC, old-network node or enclave set in Settings | That endpoint | Direct by design; the editor says so ([custom endpoints](../web-wallet/custom-endpoints.md#the-private-relay)) |

Off-chain ENS gateways outside our `ensDomain` are not gateway targets, so resolving such a name fails on a pinned build rather than going direct.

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

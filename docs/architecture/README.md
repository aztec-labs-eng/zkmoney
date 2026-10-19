---
title: System architecture
---

# System architecture

How zk.money fits together: what runs where, who calls whom, and how code reaches production. Start here, then follow the links for detail.

| Page | Read it to learn |
| --- | --- |
| This page | The components, the environments, and the big picture |
| [Edge and network](edge-and-network.md) | Every public hostname, the path a request takes through CloudFront, WAF and the ALB, and the VPC |
| [Runtime flows](runtime-flows.md) | Step-by-step diagrams of wallet boot, name claim, metrics, deposits, withdrawals and the JWK job |
| [Delivery](delivery.md) | CI checks, deploys, releases, PR previews, and which identity each job uses |

Operator runbooks live under [`iac/`](../../iac/README.md).

## The big picture

The wallet is a static web app. Almost all of its work happens in the user's browser: it holds the keys, runs the Aztec PXE, and proves transactions locally. Our servers are small and supporting: they sign name claims, collect metrics, publish configuration, and keep one on-chain registry fresh. Funds move through Aztec and Ethereum contracts, with Oxide running the bridge services.

```mermaid
flowchart LR
  user["User browser"]

  subgraph aws["Our AWS account, one per tier"]
    wallet["Web wallet<br/>static site on CloudFront"]
    proxy["svc proxy Lambda<br/>wallet.zone/svc/*"]
    cdn["Config store<br/>cdn.zone"]
    acct["account-service<br/>ECS, account.zone"]
    api["zkmoney-api<br/>ECS, api.zone"]
    cron["oidc-jwk-cron<br/>ECS task, hourly"]
    db[("RDS Postgres")]
    campaign["Launch campaign<br/>Lambda + CloudFront"]
  end

  subgraph ext["Third parties"]
    node["Aztec node"]
    l1["Ethereum L1 RPC"]
    oxide["Oxide<br/>manifest, enclave,<br/>resolver, relayer"]
    predicate["Predicate"]
    posthog["PostHog"]
    xmtp["XMTP"]
    jwks["Google and Apple JWKS"]
  end

  user --> wallet
  user --> campaign
  wallet -->|"config profile"| cdn
  wallet -->|"name claim"| acct
  wallet -->|"metrics, screening"| proxy
  wallet -->|"L2 txs and sync"| node
  wallet -->|"L1 reads"| l1
  wallet -->|"deposits, withdrawals"| oxide
  wallet -->|"messages"| xmtp
  proxy --> api
  proxy --> predicate
  campaign -->|"name checks"| acct
  acct --> db
  api --> db
  api --> posthog
  acct --> l1
  cron --> jwks
  cron -->|"update key registry"| node
  acct -.->|"boot config"| cdn
  cron -.->|"boot config"| cdn
```

`zone` is the tier's DNS zone: `zk.money` on prod, `staging.zk.money` and `dev.zk.money` on the others.

## Components

### Ours

| Component | What it does | Code | Runs on | Public host (prod) |
| --- | --- | --- | --- | --- |
| Web wallet | The wallet app: keys, PXE, proving, UI | `packages/web-wallet` | S3 + CloudFront | `wallet.zk.money` |
| svc proxy | Same-origin proxy for metrics and address screening; adds server-side keys | `iac/modules/app-tier/modules/web-wallet/lambda` | Lambda in the VPC | `wallet.zk.money/svc/*` |
| account-service | Signs name claims (`NameClaim`) and registration terms; holds the domain-owner key | `packages/backend/account-service` | ECS Fargate, port 5060 | `account.zk.money` |
| zkmoney-api | Stores analytics events and error reports; forwards to PostHog; sends feedback email | `packages/backend/zkmoney-api` | ECS Fargate, port 5070 | `api.zk.money` |
| oidc-jwk-cron | Copies Google and Apple signing keys into the on-chain `OidcKeyRegistry` | `packages/backend/oidc-jwk-cron` | ECS scheduled task, hourly | none |
| Config store | Serves the config profile: contract addresses, node URL, service URLs, Oxide pointer | `packages/backend/config-service` (publisher) | S3 + CloudFront | `cdn.zk.money` |
| Address registry | Frozen address files for old released builds | none (read-only) | S3 + CloudFront | `addresses.zk.money` |
| Tag redirect | Sends `alice.zk.money` to `wallet.zk.money/pay/alice` | `iac/modules/app-tier/function/tag-redirect.js.tftpl` | CloudFront Function | `*.zk.money` |
| Launch campaign | Sign-up site, invites, name reservation, web push | `packages/launch-campaign-web` | Lambda, API Gateway, RDS, CloudFront | `launch.zk.money`, `invite.zk.money`, `api.launch.zk.money` |
| Desktop launcher | Serves the wallet bundle from the user's machine | `packages/web-wallet-desktop` | User's computer | none |
| Paylink page | Redirects paylinks to the wallet | `packages/paylink-web` | Vercel | `paylink.zk.money` |
| Cloud console | Internal console that reads error reports | separate repo `aztec-labs-eng/cloud-console` | ECS in the staging account | internal |

### Third parties

| Service | Used by | For |
| --- | --- | --- |
| Aztec node | wallet, oidc-jwk-cron, contract deploys | L2 state, sending L2 transactions |
| Ethereum L1 RPC | wallet, account-service | L1 reads; services use a paid endpoint from SSM, the profile carries a public one |
| Oxide | wallet, account-service | Bridge contracts and the deployment manifest; the enclave co-signs withdrawals; the resolver and relayer run deposits and releases |
| Predicate | wallet via `/svc/predicate` | Screening L1 addresses before a withdrawal |
| PostHog | zkmoney-api, campaign | Product analytics |
| Mailgun | zkmoney-api | Feedback email from `mailgun.zk.money` |
| XMTP | wallet | Payment requests and transfer notifications |
| Google, Apple | oidc-jwk-cron, wallet | OIDC signing keys, Google sign-in |
| X | campaign | Sign in with X |

## Environments

Three tiers, each in its own AWS account. They share one Terraform shape; only the per-tier settings differ.

| | dev | staging | prod |
| --- | --- | --- | --- |
| Purpose | Feature-branch testing | Rehearsal of prod on testnet | Real users, real funds |
| AWS account | `537528034684` | `482881544723` | `478111025638` |
| Region | `eu-west-2` (campaign too) | `eu-west-2` (campaign `us-east-1`) | `eu-west-2` (campaign `us-east-1`) |
| Aztec network | testnet | testnet | mainnet |
| L1 chain | Sepolia | Sepolia | Ethereum mainnet |
| Wallet | `wallet.dev.zk.money` | `wallet.staging.zk.money` | `wallet.zk.money` |
| Config profile id | `dev-v5` | `staging-v5` | `prod-v5` |
| Deploys | Dispatch from a branch | Merge to `next`, or dispatch | Release tag `v<semver>` |
| Sizing | 1 task per service, 1 NAT, small DB | Same as dev | 2+ tasks, 2 NATs, Multi-AZ DB |
| Alarms notify | No | No | Slack |

The full list of per-tier differences is in [`iac/zkmoney-app/README.md`](../../iac/zkmoney-app/README.md#what-differs-per-tier).

## Configuration: how services find each other

Nothing hard-codes another service's address. Two mechanisms carry it.

| Mechanism | What it is | Written by | Read by |
| --- | --- | --- | --- |
| Config profile | Public JSON at `cdn.<zone>/profiles/v5/current.json`: contract addresses, node URL, public L1 RPC, service URLs, Oxide manifest pointer | The deploy (`.github/scripts/publish-manifest.sh`) | Wallet at boot (a copy is baked into each build as a fallback), account-service and oidc-jwk-cron at boot |
| SSM facts | Plain strings under `/obsidion/<env>/facts/*`: bucket names, distribution ids, ECR URL, cluster, service URLs | Terraform (`iac/zkmoney-app/ssm-facts.tf`) | Deploy scripts (`.github/scripts/read-ssm-facts.sh`) |
| SSM secrets | SecureStrings under `/obsidion/<env>/<service>/*` | Operators (`iac/scripts/seed-secrets.sh`) | Each service at boot, scoped by IAM to its own path |

```mermaid
flowchart LR
  tf["Terraform apply"] -->|"bucket, cluster, URLs"| facts[("SSM facts")]
  facts --> deploy["Deploy scripts"]
  deploy -->|"contracts + service URLs"| profile[("Config profile<br/>cdn.zone")]
  oxidem[("Oxide manifest")] -.->|"pointer in profile"| profile
  profile --> wallet["Wallet"]
  profile --> acct["account-service"]
  profile --> cron["oidc-jwk-cron"]
  seed["seed-secrets.sh"] --> secrets[("SSM secrets")]
  secrets --> acct
  secrets --> cron
  secrets --> api["zkmoney-api"]
  secrets --> proxy["svc proxy"]
```

Services check the profile at boot and refuse to start if its id or network does not match what the tier expects (`CONFIG_EXPECTED_PROFILE_ID`, `NETWORK`). A crash loop after a deploy usually means the profile is missing or wrong.

## Related docs

- [Package layering](../../CLAUDE.md#package-layering): which package owns which kind of code.
- [SIPA deposits](../bridge/sipa-deposits.md) and [Withdrawals](../bridge/withdrawals.md): the bridge protocols in depth.
- [Custom endpoints](../web-wallet/custom-endpoints.md): how users can point the wallet at their own node or RPC.
- [Metrics environments](../analytics/environments.md): where analytics go per tier.

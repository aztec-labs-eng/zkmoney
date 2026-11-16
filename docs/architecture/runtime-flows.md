---
title: Runtime flows
---

# Runtime flows

Step-by-step diagrams of what crosses a network boundary when a user does something. Each diagram shows only the hops between processes; the linked docs cover the protocol detail.

| Flow | Starts when | Key components |
| --- | --- | --- |
| [Wallet boot](#wallet-boot) | A user opens the wallet | Config store, Oxide manifest, Aztec node |
| [Claim a name](#claim-a-name) | A user picks a `@name` | account-service, Oxide registration contracts |
| [Metrics and error reports](#metrics-and-error-reports) | The wallet sends an event or a crash report | svc proxy, zkmoney-api, PostHog |
| [Address screening](#address-screening) | A user withdraws to an L1 address | svc proxy, Predicate |
| [Deposit](#deposit) | Someone sends tokens to a user on L1 | Oxide resolver and relayer, Aztec |
| [Withdrawal](#withdrawal) | A user moves funds back to L1 | Aztec, Oxide enclave and relayer |
| [Tag link](#tag-link) | Someone opens `alice.zk.money` | Tag redirect, wallet pay page |

`zone` below means the tier's DNS zone (`zk.money` on prod).

## Wallet boot

The bundle carries a copy of the tier's config profile from build time. At boot the wallet fetches the live profile and falls back to the baked copy if the config store is unreachable.

```mermaid
sequenceDiagram
  participant U as Browser
  participant W as wallet.zone CloudFront
  participant C as cdn.zone config store
  participant O as Oxide manifest
  participant N as Aztec node

  U->>W: GET index.html and hashed assets
  W-->>U: Static bundle with baked profile
  U->>C: GET profiles/v5/current.json
  C-->>U: Profile with contracts, node URL, service URLs, Oxide pointer
  Note over U: Check profile id, network and expiry. On failure, use the baked copy
  U->>O: Fetch the Oxide manifest entry the profile points at
  O-->>U: Portal, token, registry, enclave URL, resolver URL
  U->>N: Connect the in-browser PXE and sync
```

- Build-time inputs (`VITE_*`) and user overrides in Settings can replace the node and L1 RPC URLs. See [Custom endpoints](../web-wallet/custom-endpoints.md).
- The desktop launcher serves the same bundle from the user's machine and may point it at another profile URL.

## Claim a name

account-service signs a `NameClaim` with the tier's domain-owner key and attaches `SignedTerms` that set the registration fee and minimum deposit. The user's own deposit pays for registration.

```mermaid
sequenceDiagram
  participant U as Wallet
  participant CF as account.zone CloudFront and WAF
  participant A as account-service
  participant DB as RDS account_service
  participant K as KMS domain-owner key
  participant L1 as Ethereum L1

  U->>CF: POST /domain/sign with name and bootstrap-key signature
  CF->>A: Forward via ALB
  A->>DB: Check blocklist, reservations and per-device ledger
  A->>K: kms Sign NameClaim and SignedTerms
  K-->>A: Signatures
  A->>DB: Record claim and terms grant
  A-->>U: NameClaim and SignedTerms
  U->>L1: Fund the registration SIPA address
  Note over L1: Oxide sweeps the SIPA and the RegistrationController registers the name
```

- Every mutating route checks the wallet's bootstrap-key signature (`x-obsidion-bootstrap-signature`).
- On dev the domain-owner key is a raw SSM secret, not KMS.
- `FREEZE=true` in SSM makes every mutating route return 503. See [account-service runbook](../../iac/docs/services.md#account-service).
- Detail: [`packages/backend/account-service/README.md`](../../packages/backend/account-service/README.md), [Golden ticket](../paylink/golden-ticket.md).

## Metrics and error reports

The wallet sends analytics to its own origin. The proxy adds the ingest key so the key never ships in the bundle.

```mermaid
sequenceDiagram
  participant U as Wallet
  participant W as wallet.zone CloudFront
  participant P as svc proxy Lambda
  participant API as api.zone zkmoney-api
  participant DB as RDS zkmoney_api
  participant PH as PostHog

  U->>W: POST /svc/usage/events
  W->>P: Forward with x-origin-verify and x-obsidion-viewer-ip
  P->>P: Look up route usage in PROXY_ROUTES
  P->>API: POST /v1/usage/events with x-metrics-key, via NAT
  API->>DB: Insert event
  API-->>PH: Forward a copy when a PostHog key is set
  API-->>U: 2xx
```

- Error reports follow the same path to `/v1/usage/error-reports`. zkmoney-api stores them in Postgres, or sends them on to Sentry in a tier with `SENTRY_DSN`; see [Error reports](../analytics/dashboards.md#error-reports-ult-827). The deprecated cloud console read them through a restricted view; see [Cloud console read contract](../cloud-console-read-contract.md).
- Feedback goes to `/v1/usage/feedback` and is emailed through Mailgun.
- Delivery is fire-and-forget: if zkmoney-api is down, events are dropped, not queued.
- Per-tier destinations: [Metrics environments](../analytics/environments.md).

## Failures and alarms

Backend services log to CloudWatch through ECS. Alarms are metric-based and defined in `iac/modules/app-tier/observability.tf`:

- ECS: a service running fewer tasks than it should, unhealthy load-balancer targets, five or more target 5xx responses in five minutes, and CPU or memory above 85 percent.
- Load balancer: five or more 5xx responses of its own in five minutes.
- RDS: low free storage, high CPU, low freeable memory, too many connections, and RDS low-storage events.
- The wallet's proxy Lambda: any throttle, or three or more errors in five minutes.
- CloudFront: a 5xx rate above two percent with at least twenty requests, per distribution, in us-east-1.
- One log metric filter counts zkmoney-api's `posthog.forward.dropped` events.

Alarms publish to the tier's SNS notification topic. In prod that topic reaches Slack and Grafana OnCall (`iac/accounts/prod/slack.tf`, `iac/accounts/prod/oncall.tf`). No alarm fires on a general `console.error` line, and a new error report alerts nobody unless the tier forwards reports to Sentry, where an alert rule can watch new issues.

## Address screening

Before a withdrawal to an L1 address, the wallet asks Predicate for an attestation. The proxy injects the Predicate API key.

```mermaid
sequenceDiagram
  participant U as Wallet
  participant P as svc proxy Lambda
  participant PR as api.predicate.io

  U->>P: POST /svc/predicate/v2/attestation
  P->>PR: POST /v2/attestation with x-api-key
  PR-->>U: Attestation or refusal
```

## Deposit

A deposit is a plain L1 token transfer to a fresh address that only the recipient can claim. Oxide's relayer sweeps it into the bridge.

```mermaid
sequenceDiagram
  participant S as Sender wallet
  participant R as Oxide resolver
  participant L1 as Ethereum L1
  participant N as Aztec L2
  participant X as Oxide relayer
  participant U as Recipient wallet

  S->>R: Resolve recipient name to a SIPA address
  R-->>S: Address and proof
  S->>L1: Transfer tokens to the SIPA address
  S->>N: Publish the SIPA event and sweep operation
  X->>N: Read the sweep operation
  X->>L1: Deploy and sweep the SIPA into the Portal
  L1-->>N: An L2 block takes in the L1 to L2 message
  U->>N: Detect the SIPA event and simulate store_deposit
  Note over U: Balance shows. The deposit is consumed by a later spend
```

Detail: [SIPA deposits](../bridge/sipa-deposits.md).

## Withdrawal

A withdrawal burns the token privately on L2 and releases it on L1 once the L2 block is proven. Oxide's relayer submits the release; the owner can, from the burn's recovery events, if it does not.

The wallet starts from the token's L2 address. The manifest only says which tokens exist: the bridge that lists the token names the Portal its immutables are read from. Those immutables give the Portal, the `TeeRegistry`, the portal domain, the name, the symbol and the decimals, and every token call checks the address commits to them. One enclave fleet serves every token of a deployment; the wallet keeps one signer per portal domain and seals each request to that domain.

```mermaid
sequenceDiagram
  participant U as Wallet
  participant O as Oxide manifest
  participant L1 as Ethereum L1 Portal
  participant E as Oxide enclave
  participant N as Aztec L2
  participant X as Oxide relayer

  U->>O: Which bridge lists this token?
  O-->>U: Its Portal and the deployment's fleet URL
  U->>L1: Read the token's immutables off the Portal
  U->>E: Pin an enclave registered on the immutables' TeeRegistry
  U->>E: Sign the burn, sealed to the token's portal domain
  U->>N: One private tx with the burn and its finalization request
  X->>N: Read the finalization request
  Note over X: Wait until the checkpoint is proven and the message is in the Outbox
  X->>E: Get the enclave co-signature over the proven release
  X->>L1: OxidePortal.withdraw
  L1->>L1: Check payload, checkpoint, co-signature, Outbox membership
  L1-->>U: Tokens to the recipient, tips to relayer and prover
  U->>L1: Read isWithdrawalSpent and mark done
```

Detail: [Withdrawals](../bridge/withdrawals.md).

## JWK refresh

The `oidc-jwk-cron` backend task is retired. Backend deployments do not build its image or provision its hourly schedule. Its source remains available for operator use.

## Tag link

Prod only. A single-label host that has no record of its own lands on the tag redirect.

```mermaid
sequenceDiagram
  participant V as Visitor
  participant T as CloudFront star.zk.money
  participant W as wallet.zk.money

  V->>T: GET alice.zk.money
  T-->>V: 302 to wallet.zk.money/pay/alice
  V->>W: GET /pay/alice
  W-->>V: Pay page
```

A host that is not a tag shape goes to the wallet root. Zone hostnames are reserved tags, so no tag is shadowed by a record of its own.

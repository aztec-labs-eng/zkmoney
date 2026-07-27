---
title: Scorecards glossary
---

# Glossary

Every term the [scorecards](README.md#component-groupings) use that goes beyond basic Ethereum and
Aztec knowledge. If a card uses a term that is not here and not obvious, that is a defect in the
card. Add the term.

## Scoring terms

- **Tier 0 / 1 / 2** — the worst incident we can imagine for a component. Tier 0 is loss of funds.
  Tier 1 is more than one hour of inability to serve a critical user journey. Tier 2 is everything
  else. The tier describes the worst case, not the current state.
- **SLO (service level objective)** — a target for something measurable about a service, for example
  "99% of onboarding requests succeed". An SLO-backed alert fires when the service is at risk of
  missing the target, not after a component has already stopped.
- **RTO (recovery time objective)** — how long until the component works again.
- **RPO (recovery point objective)** — how much data you can lose.
- **SPOF (single point of failure)** — anything without redundancy whose loss stops the component.
  This includes a single human who alone understands something.
- **Fail closed** — when a check cannot pass, refuse the operation. The opposite, fail open, would
  continue without the check.
- **Drill** — a deliberate rehearsal of a recovery procedure. An untested procedure is not a
  procedure.

## Apple, passkeys, and device identity

- **Passkey** — a key pair created and held by the device or password manager. The private key never
  leaves it. The user approves each use with Face ID, Touch ID, or a PIN.
- **RP (Relying Party)** — in WebAuthn, the service a passkey belongs to. The RP ID is a domain
  name. A credential works only for the RP ID that created it, so the RP ID cannot change without
  every user enrolling a new passkey.
- **Related origins** — a `/.well-known/webauthn` file that lists other origins allowed to use the
  same RP ID. Without an entry, an origin cannot run a passkey ceremony for that RP.
- **AASA (`apple-app-site-association`)** — a JSON file served at a domain's `/.well-known/` path.
  It names the app IDs that the domain trusts, for universal links (`applinks`) and for passkeys
  (`webcredentials`). Apple's CDN caches it for up to about 24 hours.
- **Universal link** — an `https` URL that opens the native app instead of the browser, when the app
  is installed. The AASA controls which paths do this.
- **App Attest** — Apple's device-identity attestation. The app proves to a backend that the request
  comes from a genuine, unmodified build on real Apple hardware. Each device holds a P-256 key in
  the Secure Enclave and signs an assertion per request.
- **PRF (pseudorandom function) extension** — a WebAuthn feature. The passkey derives a stable
  secret for the app, which lets the wallet's master key come from the passkey instead of from
  storage.
- **Secure Enclave** — the separate security chip on Apple devices. Keys generated there never leave
  it.
- **CAS (compare-and-swap)** — one atomic database update that writes only if the stored value still
  satisfies a condition. In the App-Attest gate, the update advances a device's assertion counter
  only if the new value is greater, so a replayed assertion is rejected. The alternative, read the
  counter and then write it, lets two concurrent requests both pass the check.

## Aztec

- **PXE (Private Execution Environment)** — the component that executes and proves private
  transactions. The wallet runs one on the device or in the browser tab, so private data stays
  local.
- **Fee juice** — the asset that Aztec transactions pay fees in.
- **FPC (Fee Payment Contract)** — a contract that pays another account's transaction fee. This is
  how the wallet sponsors fees for a user who holds no fee juice.
- **Class id** — the identifier Aztec derives from a contract's compiled bytecode. Artifacts baked
  into a client, and notes that hash a class id, break if the contract is recompiled differently.
- **VK (verification key)** — the key a verifier uses to check a zero-knowledge proof. A VK must
  match the circuit that produced the proof. A mismatch reverts on-chain.
- **CRS (cryptographic reference string)** — trusted-setup data the prover needs. It is ~71MB, and
  the mobile app bundles it so it never downloads at runtime.
- **zkJWT** — a circuit that proves the holder has a valid Google or Apple login token, without
  revealing the token. The email paylink flavour uses it.
- **Note / nullifier** — a private balance record, and the value spent to invalidate it.

## Ethereum

- **EOA (externally owned account)** — a plain address controlled by a private key, not a contract.
- **CREATE2** — a deployment method that puts a contract at an address computed in advance, so the
  address is known before the contract exists.
- **EIP-712** — the standard for signing structured data, so a wallet can show what is being signed.
  The `NameClaim` that authorizes a name is an EIP-712 message.
- **ERC-4337 (account abstraction)** — lets a smart contract act as a user's account. Four roles:
  the **account** sends a **UserOp**; a **bundler** submits UserOps to the shared **EntryPoint**
  contract and pays the L1 gas; a **paymaster** can reimburse that gas so the user pays nothing.
- **EIP-7951** — adds a precompile that verifies P-256 signatures on L1. Needed because passkeys and
  App Attest use P-256, which Ethereum cannot verify natively.
- **P-256 / secp256k1** — two elliptic curves. Apple uses P-256; Ethereum uses secp256k1 natively.
- **ENS (Ethereum Name Service)** — maps human-readable names to addresses and records.
- **CCIP-Read (EIP-3668)** — a contract answers a lookup by telling the client where to fetch a
  signed answer off-chain, then verifies it. This is how a name resolves to a freshly derived
  deposit address.
- **SIPA** — the single-use stealth deposit address that oxide derives for a recipient. A sender
  pays it, and a relayer sweeps the funds into the portal.
- **TEE (trusted execution environment)** — hardware-isolated compute. oxide runs one to co-sign
  notes, so a flaw in the proving system alone cannot move funds.
- **Portal** — the L1 contract that holds deposited funds and pays out withdrawals.

## Wallet keys and client storage

- **MSK (master secret key)** — the wallet's root secret. Other keys derive from it.
- **OPFS (Origin Private File System)** — a private file area in the browser, one per origin. It is
  not visible to the user, and it is **not** encrypted unless the application encrypts it.
- **SAH pool (storage access handle pool)** — the mechanism SQLite uses to keep OPFS files open. One
  pool holds an exclusive lock on one directory, so two stores in one tab need separate directories.
- **IndexedDB** — the browser's built-in key-value database.
- **AES-256-GCM / ChaCha20** — two authenticated ciphers. The record store uses AES-256-GCM; the
  SQLite page cipher offers ChaCha20.
- **JSI (JavaScript Interface)** — a React Native feature that lets JavaScript call native code
  directly, with no serialization. The mobile app uses it to reach native Rust cryptography.
- **WASM (WebAssembly)** — portable compiled code that runs in a browser. It does not work in React
  Native, which is why the mobile app replaces the WASM parts with native Rust.

## Login tokens

- **OIDC (OpenID Connect)** — the standard behind "sign in with Google" and "sign in with Apple".
- **JWK / JWKS (JSON Web Key / Key Set)** — a public key in JSON form, and the published set of
  them. Google and Apple rotate their sets. A contract that verifies their tokens needs the current
  set on-chain, which is what the JWK cron publishes.

## Infrastructure

- **Terraform / tfstate** — infrastructure defined as code, and the file recording what Terraform
  created. Losing tfstate means Terraform no longer knows what exists.
- **ECS / Fargate** — the AWS container runner. Fargate runs containers with no servers to manage. A
  **task** is one running container, a **service** keeps a set number of tasks alive, and a **roll**
  replaces running tasks with a new revision.
- **Deployment circuit breaker** — the ECS setting that reverts a roll automatically when the new
  tasks fail their health checks.
- **ECR** — the AWS container image registry. **Immutable** means a tag can never point at a
  different image later, so a tag always identifies one exact build.
- **ALB (Application Load Balancer)** — the AWS load balancer in front of the services.
- **RDS** — AWS managed Postgres here. **Multi-AZ** keeps a synchronous standby in a second
  availability zone; single-AZ does not.
- **AZ (availability zone)** — one isolated datacenter inside an AWS region.
- **S3 / CloudFront** — AWS object storage, and the AWS CDN in front of it. S3 **versioning** keeps
  every overwritten version of an object, so an overwrite is reversible.
- **ACM** — AWS Certificate Manager, which issues the TLS certificates.
- **KMS (Key Management Service)** — keys live inside AWS and sign without ever being exported.
  **BYOK (bring your own key)** means we generated the key elsewhere and imported it, so we also
  hold an offline backup.
- **SSM Parameter Store** — the AWS configuration and secret store. A **SecureString** is an
  encrypted parameter.
- **IAM / GitHub OIDC role** — AWS access control, and a role a GitHub workflow can assume with no
  stored AWS credentials.
- **SNS** — the AWS notification service, the usual destination for an alarm.
- **CloudWatch** — AWS logs and metrics.
- **SSO / MFA** — single sign-on, and multi-factor authentication.
- **PAT (personal access token)** — a long-lived credential for an account, used here to read a
  private submodule.
- **DNSSEC / KSK (key-signing key)** — DNSSEC signs DNS answers so a resolver can detect tampering.
  The key-signing key is the top key in that chain of signatures.
- **SPF / DMARC** — DNS records that state who may send email for a domain, and what a receiver
  should do with messages that fail the check.
- **CNAME / A / AAAA / NS / TXT** — DNS record types. A CNAME points one name at another, A and AAAA
  point a name at an IPv4 or IPv6 address, NS delegates a subdomain, and TXT holds arbitrary text.

## Release and review

- **`next` / `main`** — `next` is the trunk that every PR merges into. `main` is a pointer to the
  last commit cleared for production; it only moves forward.
- **rc tag / `v` tag** — an `rc-1.2.3` tag deploys to staging. A `v1.2.3` tag deploys to production.
  Tags are immutable: one tag always names one commit.
- **Promote** — move `main` forward to a commit that staging has already proven, then tag it for
  production.
- **Migration** — three unrelated things in these cards, so each use is qualified. A **schema
  migration** is a SQL file that changes a service's database structure. A **generation migration**
  moves a user's balance and state from one deployed wallet stack to the next, for example V4 to V5;
  that is user journey 10. A **contract migration** moves state onto a newly deployed contract
  version, which is necessary because a deployed contract cannot be changed.
- **Codex PR review** — the automated review workflow. It is advisory, opt-in per PR by label, and
  never blocks a merge.
- **Sybil attack** — one person creates many identities to get past a per-identity limit.
- **POC (proof of concept)** — code that demonstrates an approach but is not built to ship.

## Product

- **Tag / name** — the human-readable name a user claims, which senders resolve to pay them.
- **Paylink** — a link that carries a claimable payment. The payload rides in the URL **fragment**,
  the part after `#`, which browsers never send to a server. A paylink is therefore self-contained
  and needs no server, but anyone who reads the fragment can claim it.
- **XMTP** — a decentralized messaging protocol. The wallet publishes an on-chain binding so
  contacts can message an account.
- **oxide** — the separate infrastructure layer this wallet is built on: the portal, token, pool,
  account registry, resolver, relayer, and TEE. It has [its own scorecards](README.md#motivation) in
  its own repo, and these cards name its components as dependencies without scoring them.

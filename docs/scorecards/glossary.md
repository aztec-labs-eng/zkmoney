---
title: Scorecards glossary
---

# Glossary

Every term the [scorecards](README.md#component-groupings) use that goes beyond basic Ethereum and
Aztec knowledge. If a card uses a term that is not here and not obvious, that is a defect in the
card. Add the term.

## Scoring terms

### Tier 0, 1, and 2

The worst incident we can imagine for a component. Tier 0 is loss of funds. Tier 1 is more than one
hour of inability to serve a critical user journey. Tier 2 is everything else. The tier describes
the worst case, not the current state.

### SLO (service level objective)

A target for something measurable about a service, for example "99% of onboarding requests succeed".
An SLO-backed alert fires when the service is at risk of missing the target, not after a component
has already stopped.

### RTO (recovery time objective)

How long until the component works again.

### RPO (recovery point objective)

How much data you can lose.

### SPOF (single point of failure)

Anything without redundancy whose loss stops the component. This includes a single human who alone
understands something.

### Headroom (safety factor)

The load at which the component is confirmed to break, divided by the peak load expected of it. Each
card repeats this definition in its Scalability section.

## Checks and failure vocabulary

### Fail closed

When a check cannot pass, refuse the operation. The opposite, fail open, would continue without the
check.

### Preflight

A check that runs before the real work, and stops that work if the check fails. The cards use it in
two operational senses, always qualified. A **boot preflight** runs at startup: account-service has
three, and it refuses to serve traffic if any of them fails. A **pre-write preflight** validates
input before something is written: `sync-from-oxide` validates oxide's manifest against a strict
schema, and against the commit the reader expects, before it patches addresses into the registry. A
third use is unrelated: a **CORS preflight** is the `OPTIONS` request a browser sends before a
cross-origin request. That is standard browser behaviour and has nothing to do with the other two.

### Drift

Two things that must agree have stopped agreeing, and nothing failed loudly when they did. The usual
pair in these cards is a compiled artifact and the deployed contract it is supposed to match.

### Sentinel

A CI check that recomputes a value and compares it to the value recorded in the repo. It exists so
that drift fails a build instead of failing on-chain.

### One-shot

A stored record that permits an action exactly once, for example one sponsored signup per device. If
the record is lost, the action becomes available again.

### Idempotent

Running it twice has the same effect as running it once.

### Soundness

The property that a proof system cannot be made to accept a false statement. A soundness bug lets an
attacker prove something untrue, which is why it is always a Tier-0 concern.

### Freeze

Two unrelated things. `FREEZE=true` is account-service's own kill-switch: every mutating endpoint
returns 503, with no restart needed. An **oxide portal freeze** is the protocol's emergency stop on
L1, after which deposits and withdrawals have to leave through refund paths.

## Contract artifacts and proofs

### Class id

The identifier Aztec derives from a contract's compiled bytecode. Artifacts baked into a client, and
notes that hash a class id, break if the contract is recompiled differently. This is the pair that
[drift](#drift) and the class-id [sentinels](#sentinel) exist to protect.

### VK (verification key)

The key a verifier uses to check a zero-knowledge proof. A VK must match the circuit that produced
the proof. A mismatch reverts on-chain.

### CRS (cryptographic reference string)

Trusted-setup data the prover needs. It is ~71MB, and the mobile app bundles it so it never
downloads at runtime.

### zkJWT

A circuit that proves the holder has a valid Google or Apple login token, without revealing the
token. The email paylink flavour uses it.

## Apple, passkeys, and device identity

### Passkey

A key pair created and held by the device or password manager. The private key never leaves it. The
user approves each use with Face ID, Touch ID, or a PIN.

### RP (Relying Party)

In WebAuthn, the service a passkey belongs to. The RP ID is a domain name. A credential works only
for the RP ID that created it, so the RP ID cannot change without every user enrolling a new
passkey.

### Related origins

A `/.well-known/webauthn` file that lists other origins allowed to use the same RP ID. Without an
entry, an origin cannot run a passkey ceremony for that RP.

### AASA (apple-app-site-association)

A JSON file served at a domain's `/.well-known/` path. It names the app IDs that the domain trusts,
for universal links (`applinks`) and for passkeys (`webcredentials`). Apple's CDN caches it for up
to about 24 hours.

### Universal link

An `https` URL that opens the native app instead of the browser, when the app is installed. The AASA
controls which paths do this.

### App Attest

Apple's device-identity attestation. The app proves to a backend that the request comes from a
genuine, unmodified build on real Apple hardware. Each device holds a P-256 key in the Secure
Enclave and signs an assertion per request.

### PRF extension

A WebAuthn feature. The passkey derives a stable secret for the app, which lets the wallet's master
key come from the passkey instead of from storage.

### Secure Enclave

The separate security chip on Apple devices. Keys generated there never leave it.

### CAS (compare-and-swap)

One atomic database update that writes only if the stored value still satisfies a condition. In the
App-Attest gate, the update advances a device's assertion counter only if the new value is greater,
so a replayed assertion is rejected. The alternative, read the counter and then write it, lets two
concurrent requests both pass the check.

## Ethereum

### CREATE2

A deployment method that puts a contract at an address computed in advance, so the address is known
before the contract exists.

### EIP-712

The standard for signing structured data, so a wallet can show what is being signed. The `NameClaim`
that authorizes a name is an EIP-712 message.

### ERC-4337 (account abstraction)

Lets a smart contract act as a user's account. Four roles: the **account** sends a **UserOp**; a
**bundler** submits UserOps to the shared **EntryPoint** contract and pays the L1 gas; a
**paymaster** can reimburse that gas so the user pays nothing.

### EIP-7951

Adds a precompile that verifies P-256 signatures on L1. Needed because passkeys and App Attest use
P-256, which Ethereum cannot verify natively.

### P-256 and secp256k1

Two elliptic curves. Apple uses P-256; Ethereum uses secp256k1 natively.

### ENS (Ethereum Name Service)

Maps human-readable names to addresses and records.

### CCIP-Read (EIP-3668)

A contract answers a lookup by telling the client where to fetch a signed answer off-chain, then
verifies it. This is how a name resolves to a freshly derived deposit address.

### SIPA

The single-use stealth deposit address that oxide derives for a recipient. A sender pays it, and a
relayer sweeps the funds into the portal.

### TEE (trusted execution environment)

Hardware-isolated compute. oxide runs one to co-sign notes, so a flaw in the proving system alone
cannot move funds.

### Portal

The L1 contract that holds deposited funds and pays out withdrawals.

## Wallet keys and client storage

### MSK (master secret key)

The wallet's root secret. Other keys derive from it.

### OPFS (Origin Private File System)

A private file area in the browser, one per origin. It is not visible to the user, and it is **not**
encrypted unless the application encrypts it.

### SAH pool (storage access handle pool)

The mechanism SQLite uses to keep OPFS files open. One pool holds an exclusive lock on one
directory, so two stores in one tab need separate directories.

### IndexedDB

The browser's built-in key-value database.

### AES-256-GCM and ChaCha20

Two authenticated ciphers. The record store uses AES-256-GCM; the SQLite page cipher offers
ChaCha20.

### JSI (JavaScript Interface)

A React Native feature that lets JavaScript call native code directly, with no serialization. The
mobile app uses it to reach native Rust cryptography.

### WASM (WebAssembly)

Portable compiled code that runs in a browser. It does not work in React Native, which is why the
mobile app replaces the WASM parts with native Rust.

## Login tokens

### OIDC (OpenID Connect)

The standard behind "sign in with Google" and "sign in with Apple".

### JWK and JWKS

A public key in JSON form, and the published set of them. Google and Apple rotate their sets. A
contract that verifies their tokens needs the current set on-chain, which is what the JWK cron
publishes.

## Infrastructure

### Terraform and tfstate

Infrastructure defined as code, and the file recording what Terraform created. Losing tfstate means
Terraform no longer knows what exists.

### ECS and Fargate

The AWS container runner. Fargate runs containers with no servers to manage. A **task** is one
running container, a **service** keeps a set number of tasks alive, and a **roll** replaces running
tasks with a new revision.

### Deployment circuit breaker

The ECS setting that reverts a roll automatically when the new tasks fail their health checks.

### ECR

The AWS container image registry. **Immutable** means a tag can never point at a different image
later, so a tag always identifies one exact build.

### ALB (Application Load Balancer)

The AWS load balancer in front of the services.

### RDS

AWS managed Postgres here. **Multi-AZ** keeps a synchronous standby in a second availability zone;
single-AZ does not.

### AZ (availability zone)

One isolated datacenter inside an AWS region.

### S3 and CloudFront

AWS object storage, and the AWS CDN in front of it. S3 **versioning** keeps every overwritten
version of an object, so an overwrite is reversible.

### ACM

AWS Certificate Manager, which issues the TLS certificates.

### KMS (Key Management Service)

Keys live inside AWS and sign without ever being exported. **BYOK (bring your own key)** means we
generated the key elsewhere and imported it, so we also hold an offline backup.

### SSM Parameter Store

The AWS configuration and secret store. A **SecureString** is an encrypted parameter.

### IAM and GitHub OIDC role

AWS access control, and a role a GitHub workflow can assume with no stored AWS credentials.

### SNS

The AWS notification service, the usual destination for an alarm.

### CloudWatch

AWS logs and metrics.

### SSO and MFA

Single sign-on, and multi-factor authentication.

### PAT (personal access token)

A long-lived credential for an account, used here to read a private submodule.

### DNSSEC and KSK (key-signing key)

DNSSEC signs DNS answers so a resolver can detect tampering. The key-signing key is the top key in
that chain of signatures.

### SPF and DMARC

DNS records that state who may send email for a domain, and what a receiver should do with messages
that fail the check.

### DNS record types

DNS record types. A CNAME points one name at another, A and AAAA point a name at an IPv4 or IPv6
address, NS delegates a subdomain, and TXT holds arbitrary text.

## Release and review

### next and main

`next` is the trunk that every PR merges into. `main` is a pointer to the last commit cleared for
production; it only moves forward.

### rc tag and v tag

An `rc-1.2.3` tag deploys to staging. A `v1.2.3` tag deploys to production. Tags are immutable: one
tag always names one commit.

### Promote

Move `main` forward to a commit that staging has already proven, then tag it for production.

### Dispatch

Start a GitHub Actions workflow by hand from the Actions UI, instead of by a push or a tag.
`workflow_dispatch` is the trigger that allows it.

### Cutover

The moment a system switches from one deployment to the next, for example testnet to mainnet, or V4
to V5.

### Migration

Three unrelated things in these cards, so each use is qualified. A **schema migration** is a SQL
file that changes a service's database structure. A **generation migration** moves a user's balance
and state from one deployed wallet stack to the next, for example V4 to V5; that is user journey 10.
A **contract migration** moves state onto a newly deployed contract version, which is necessary
because a deployed contract cannot be changed.

### Codex PR review

The automated review workflow. It is advisory, opt-in per PR by label, and never blocks a merge.

### Sybil attack

One person creates many identities to get past a per-identity limit.

### POC (proof of concept)

Code that demonstrates an approach but is not built to ship.

## Product

### Tag and name

The human-readable name a user claims, which senders resolve to pay them.

### Escrow

A contract that holds funds until someone satisfies a condition to claim them. A paylink's funds
wait in an escrow contract until the recipient claims them, or the creator refunds them.

### Paylink

A link that carries a claimable payment. The payload rides in the URL **fragment**, the part after
`#`, which browsers never send to a server. A paylink is therefore self-contained and needs no
server, but anyone who reads the fragment can claim it.

### XMTP

A decentralized messaging protocol. The wallet publishes an on-chain binding so contacts can message
an account.

### oxide

The separate infrastructure layer this wallet is built on: the portal, token, pool, account
registry, resolver, relayer, and TEE. It has [its own scorecards](README.md#motivation) in its own
repo, and these cards name its components as dependencies without scoring them.

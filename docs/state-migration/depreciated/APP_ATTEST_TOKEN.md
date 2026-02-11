# App Attest–Gated Token Bridge Spec (L1 Portal ↔ Aztec L2 Token Bridge)

> Purpose: define an **App Attest–gated bridging system** for a token issuer that is **more
> resilient to worst-case L2 soundness failures** than “pure ZK-only” bridges, by making **L1
> withdrawals contingent on an Apple-backed attestation + backend approval**.
>
> Non-goals:
>
> - This doc does **not** specify App Attest–based migration for _non-token_ application state.
> - This doc does **not** try to preserve full privacy during Alpha; it describes tradeoffs and
>   possible mitigations.

---

## 0) Background & motivation

Aztec Alpha may face upgrades that redeploy the rollup, and in worst cases may face **soundness
failures** where invalid L2 transitions can be accepted. In a private rollup, exploits can be harder
to detect.

For a **bridged token** (L1 collateralized), the catastrophic scenario is:

- attacker produces L2 transactions that create/spend token notes illegitimately, then
- tries to **exit to L1** via the portal.

This design makes L1 exits **not solely dependent on L2 ZK validity**, but also on a separate
verification pipeline:

- **Apple App Attest** (device + app authenticity)
- **backend accounting/approval** (issuer-controlled policy)
- **L1 portal enforcement** (no ZK verification required at the final “money leaves L1” step)

The result is closer to a “permissioned exit gate” than a purely trustless bridge.

---

## 1) Components

### 1.1 On-device components (iOS app)

- The token wallet UI and the code that creates withdrawal requests.
- App Attest key management + assertion creation.

### 1.2 Backend (issuer-operated; optional server-side TEE)

- Stores an accounting ledger for bridged token balances and/or net flows.
- Verifies App Attest (certificate chain, challenge binding, anti-replay, freshness).
- Applies policy checks (balance, limits, AML/compliance rules, incident switches).
- Produces a **backend authorization signature** consumed by the L1 portal.

> Optional: run the backend inside a server-side TEE (e.g., Intel SGX/AMD SEV) to reduce “issuer can
> tamper” perception, but it does not remove censorship power.

### 1.3 L1 Portal contract

- Custodies L1 collateral (or can mint/burn L1 tokens if issuer-controlled).
- Enforces that **withdrawals require a valid backend signature** + user intent.
- Does **not** need to verify any Aztec ZK proof in the “final release” path.

### 1.4 L2 Token Bridge / Token contract

- Normal Aztec token logic (private notes + optional public balance).
- Can still verify proofs for internal L2 correctness, but L1 safety doesn’t rely on it.

---

## 2) Trust model & security goals

### 2.1 Threats we want to mitigate

1. **Worst-case L2 soundness failure** enabling fake notes / double spends / forged transfers.
2. **Rogue clients** that craft “weird” transactions or bypass intended UX flows.
3. **Bots & automation** attempting mass withdrawal in an incident window.

### 2.2 What this system guarantees (best-effort)

- **No L1 outflow without backend approval.**
- Backend approval is only issued when:
  - request originated from a genuine iOS device running your signed app (via App Attest), and
  - backend ledger/policy allows it.

So even if L2 is compromised, the bridge can act as an **L1 safety valve**.

### 2.3 What it does _not_ guarantee

- It does not preserve full trustlessness: the backend can censor withdrawals.
- It does not prevent L2 harm _inside_ the rollup (spam, bogus transfers), only **exits to L1**.
- It does not prevent an attacker who legitimately controls their own wallet from requesting
  withdrawals—only restricts them to what your backend allows.

---

## 3) App Attest deep dive (how it works)

### 3.1 Entities & keys (simplified)

- **Apple Root CA** → signs Apple intermediates
- **Apple Intermediate** → signs App Attest credential certificates
- **Device Secure Enclave (SE)**:
  - has an immutable **device key** (Apple knows the pubkey / device identity)
  - generates **per-app App Attest keypair** (P-256) bound to the App ID
- **Your app**:
  - requests an App Attest key
  - gets a **credential certificate** (Apple-signed) attesting the key is in the SE and bound to the
    App ID
  - uses the per-app private key to sign assertions over request data

### 3.2 Attestation step (key registration)

1. App asks SE to create per-app keypair.
2. App sends attestation request to Apple (via App Attest API).
3. Apple returns a **credential certificate chain**:
   - contains public key of per-app key
   - includes App ID binding
   - has timestamps / validity windows

Backend stores:

- `appAttestKeyId` → credential cert chain → per-app public key
- status flags (revoked/blocked), registration time, last-seen

### 3.3 Assertion step (per request)

For each sensitive action (e.g., **withdraw**), the app:

1. Builds canonical `clientData` describing the request (see §4).
2. Computes `clientDataHash = H(clientData)`.
3. Calls App Attest “generate assertion”:
   - SE signs over (challenge + `clientDataHash` + counters) using per-app private key.
4. Sends to backend: `{appAttestKeyId, assertion, clientData}`.

Backend verifies:

- `clientDataHash` matches `clientData`.
- assertion signature verifies under the per-app public key from the credential.
- challenge matches a backend-issued nonce (anti replay).
- counters are monotonic (prevents replay / cloning in some cases).
- credential chain valid for Apple roots and correct App ID.

> Note: you can also include the clientData hash at attestation time, but typical secure design uses
> per-request assertions + server challenge.

---

## 4) Data model and message formats

### 4.1 Canonical withdrawal request (`WithdrawIntent`)

This is the “what the user wants to do” payload that both:

- the backend signs, and
- (ideally) the user authorizes (to prevent backend redirecting funds).

Fields (example):

- `portal`: L1 portal address
- `token`: L1 token address (or identifier)
- `recipient`: L1 recipient address
- `amount`: uint256
- `userBinding`: binds intent to the user’s wallet identity (see below)
- `nonce`: per-user nonce (or a unique request id)
- `expiry`: timestamp after which backend signature invalid
- `chainId`: L1 chain id
- `context`: optional (reason codes, risk tags, etc.)

**User binding options** You need _some_ user-specific binding that backend cannot forge without
user cooperation. Options:

- **User EOA signature** on L1 (if user has an EOA).
- **Wallet key signature** (e.g., WebAuthn / passkey signature) over `WithdrawIntent`.
- **L2 identity binding** if you have a stable cross-device key that only user controls.

If you omit this, the backend could approve a withdrawal to itself (custodial risk). So the portal
should require user intent.

### 4.2 App Attest client data (`ClientData`)

Include:

- `withdrawIntentHash`: `H(WithdrawIntent)`
- `serverChallenge`: bytes32 nonce issued by backend
- `issuedAt`: timestamp (from server or device, but server is preferred)
- `appVersion`: for telemetry / allowlist
- `deviceHint`: optional (non-identifying) info

Then:

- `clientDataHash = H(serialize(ClientData))`

The app produces an App Attest assertion signing `clientDataHash` (and challenge).

### 4.3 Backend authorization signature (`BackendAuth`)

Backend signs (EIP-712 strongly preferred on L1) over:

- the full `WithdrawIntent` (or its hash)
- plus binding to `appAttestKeyId` (optional but recommended)
- plus a backend policy version / incident mode flag (optional)

Example typed data:

- domain: `{name:"TokenPortalAuth", version:"1", chainId, verifyingContract: portal}`
- message: `WithdrawIntent` + `authNonce` + `expiry`

---

## 5) Backend accounting model (ledger)

There are two broad accounting stances. Choose explicitly.

### 5.1 Minimal “L1 safety only” ledger (recommended for privacy)

Goal: prevent L1 draining / inflation. Backend tracks:

- total deposited collateral into portal (`Σ deposits`)
- total authorized withdrawals (`Σ approvedWithdrawals`)
- optionally per-user deposit / withdrawal caps

Policy:

- enforce `approvedWithdrawalsTotal <= depositsTotal` (global invariant)
- enforce per-user or per-account limits

This **does not** detect “stolen funds inside L2” if the attacker can withdraw within global bounds,
but it prevents unlimited mint-and-drain.

### 5.2 Full per-user balance ledger (stronger safety, weaker privacy)

Backend tracks per-user balances and transfers (or net flows):

- detect double spends / inconsistent histories relative to backend
- reject withdrawals if backend does not recognize the user’s balance

This can stop theft-to-withdrawal if theft changes who “should” own funds according to backend. But:

- requires deeper observability and likely sacrifices privacy (unless you invest heavily in privacy
  tech).
- can be brittle if backend misses events, reorgs, or user uses other clients.

### 5.3 “TEE server” note

Running the ledger in a server-side TEE can help convince others you aren’t arbitrarily rewriting
balances, but:

- it doesn’t eliminate censorship,
- and it doesn’t remove the need to trust the attestation + key management for the TEE itself.

---

## 6) L1 Portal enforcement (the “money leaves L1” gate)

### 6.1 Core rule

**Withdraw on L1 requires:**

1. `BackendAuth` signature is valid for `WithdrawIntent`, not expired.
2. `WithdrawIntent` includes **user intent proof** (user signature).
3. The withdrawal request id / nonce is unused (replay protection).

If those pass, portal releases `amount` to `recipient`.

### 6.2 Why enforce on L1 (not L2)

If the L2 proving system is compromised, any check implemented as an L2 proof can be bypassed. The
L1 portal can avoid depending on L2 ZK verification entirely by:

- relying only on ECDSA / EIP-712 signature verification and standard contract logic.

### 6.3 Replay protection

- `nonce` per user or per request id stored on-chain
- and include `expiry` to limit signature window

---

## 7) End-to-end flows

### 7.1 Setup / registration (one-time)

1. App obtains App Attest per-app key id + credential chain.
2. App sends `{keyId, credentialChain}` to backend.
3. Backend verifies chain and stores `keyId → pubkey`.

### 7.2 Deposit L1 → L2 (normal)

This can remain a normal portal deposit flow.

- If you want to harden deposits too, you can optionally require App Attest + backend auth for
  deposits, but it’s less critical (deposits bring collateral in, not out).

### 7.3 Withdraw L2 → L1 (gated)

```mermaid
sequenceDiagram
  participant U as User
  participant App as iOS App
  participant SE as Secure Enclave
  participant BE as Backend Ledger/Policy
  participant L1 as L1 Portal

  U->>App: Initiate withdrawal (recipient, amount)
  App->>BE: Request challenge nonce
  BE-->>App: serverChallenge + expiry + policyVersion

  App->>App: Build WithdrawIntent + ClientData
  App->>SE: Generate App Attest assertion(clientDataHash, challenge)
  SE-->>App: assertion

  App->>BE: Submit {WithdrawIntent, userIntentSig, keyId, assertion, clientData}
  BE->>BE: Verify credential+assertion+challenge+counters
  BE->>BE: Check ledger/policy (caps, totals, risk flags)
  BE-->>App: BackendAuth signature (EIP-712)

  App->>L1: Call withdraw(WithdrawIntent, userIntentSig, BackendAuth)
  L1->>L1: Verify BackendAuth signature + expiry
  L1->>L1: Verify user intent signature binds recipient+amount
  L1->>L1: Consume nonce / requestId
  L1-->>U: Transfer token to recipient
```

---

## 8) Security analysis (what this resists)

### 8.1 Resists: “mint out of thin air then exit”

If L2 soundness allows fabricating balances, attacker still needs:

- backend to approve `WithdrawIntent`, which backend can deny if ledger/policy doesn’t support it.

### 8.2 Resists: rogue clients bypassing your app UX

If backend requires App Attest assertions:

- a custom client that is not your signed iOS app can’t easily produce a valid App Attest assertion
  for your App ID.

### 8.3 Does not fully resist: “honest app triggers bug”

If a soundness bug can be triggered via legitimate inputs, the app can produce transactions that are
“valid in the broken rules.” This design still helps at the L1 outflow stage, but it won’t prevent
L2 confusion/harm.

### 8.4 Insider risks

- If backend signing key is compromised, attacker can drain portal. Mitigations:
- HSM / TEE for backend key storage
- multi-sig / threshold signing for `BackendAuth`
- on-chain rate limits + circuit breakers

---

## 9) Tradeoffs and implications

### 9.1 Censorship & custodial perception

- Backend can refuse to sign withdrawals → practical censorship.
- If user intent signature exists, backend cannot redirect funds, but can still block.

### 9.2 Privacy

- Full per-user ledgers reduce privacy; even net-flow tracking can leak behavior. Options
  (non-exhaustive):
- **Track only what you must** for L1 safety (global invariants + caps).
- Delay / batch approvals to reduce linkability (hurts UX).
- Consider cryptographic privacy schemes for audits (complex; likely out of scope for Alpha).

### 9.3 Availability

Backend downtime halts withdrawals. Mitigations:

- replicated services
- queued “pending approvals”
- emergency mode policies (see below)

### 9.4 Platform lock-in

App Attest is iOS-specific. If you support Android later, you’ll need a parallel attestation
mechanism (e.g., Play Integrity / hardware-backed keystore attestation) and unify policy.

---

## 10) Operational modes & incident handling

### 10.1 Normal mode

- Standard ledger policy; reasonable rate limits.

### 10.2 Elevated risk mode

- Lower per-withdraw limits
- stricter heuristics
- require “fresh” App Attest assertions (short expiry)

### 10.3 Emergency freeze

- Backend refuses to sign any withdrawal above minimal safe amounts, or freezes entirely.
- Portal can optionally have an on-chain “freeze” controlled by governance / multisig (careful—this
  is also censorship power, but sometimes necessary).

---

## 11) Open questions / TODOs (important)

1. **User intent signature source**

   - What key signs the withdraw intent?
   - How does the portal verify it deterministically on L1?

2. **Ledger stance**

   - Minimal “L1-outflow safety” vs full per-user ledger.
   - If full ledger: how do you maintain correctness under reorgs/finality and external clients?

3. **Binding App Attest to user identity**

   - Do you bind per-device keyId to a user account?
   - How do you handle device migration / key rotation?

4. **Backend key management**

   - single key vs threshold signing
   - HSM/TEE protection
   - rotation and revocation procedures

5. **Policy transparency**

   - What do you tell users when they’re censored?
   - Do you publish policy rules / limits?

---

## 12) Summary

This design is an **L1-gated exit** pattern:

- App Attest narrows acceptable requests to “your real app on genuine devices.”
- Backend accounting/policy decides whether the request is allowed.
- L1 portal enforces backend authorization + user intent, and can avoid trusting L2 ZK validity.

It meaningfully reduces the blast radius of worst-case L2 soundness failures **for bridged assets**,
at the cost of:

- censorship risk,
- reduced trustlessness,
- privacy tradeoffs if you choose deep accounting.

It is a good foundation to later build migration workflows on top of (not specified here).

```
::contentReference[oaicite:0]{index=0}
```

---
title: Paylink Ideas
---
# Paylink proposals

> **Status: unimplemented proposal.** This document collects possible designs for universal payment
> links, payroll, App Clip claims, offramp integrations, and the email-claim UX. For the current
> implementation, see [`../paylink/paylinks.md`](../paylink/paylinks.md).

Any future L1 funding path described here must request a fresh Oxide SIPA and follow the
[current zk.money SIPA integration guide](../bridge/sipa-deposits.md).

# Universal Payment Links

## Parameters

- Claim Strategy
- Claim Type ID
- Chain ID

## Claim Strategy

- UltraHonk Proof
- Mega Proof
- k1 signature
- r1 signature
- Other supported signature or proof strategies

## UltraHonk / Mega Proof Strategy Parameters

- `vkey_hash` (fixed value in payment link)

Alternatively:

- `claim_type_id`
- `vkey_hash_resolver_contract` replaces `vkey_hash` and resolves `claim_type_id` to the latest
  `vkey_hash`, allowing circuit upgrades.

`vkey_hash`, or `claim_type_id` with `vkey_hash_resolver_contract`, could identify a circuit that
proves and verifies:

- Proof of Apple/Google email ownership (via ZK JWT)
- ZKPassport bound name (e.g. first name + last name, or “only Niall Cheetham can claim this payment
  link”)
- ZKPassport compliance proof (not from a sanctioned country/sanctions list)
- Any supported combination of these conditions

## Payroll (and Payment Links)

Foobar Inc. sends an aggregate `$100,000` payroll payment through a Gnosis Safe plugin and the
Gnosis Business platform. The system creates ten `$10,000` payment links, binds each link to an
employee email such as `niall@zkpassport.id`, and emails the claim instructions to each employee.

- A policy could restrict recipient email domains to an allowed value such as `zkpassport.id`.

### Issuance networks

- Ethereum L1 (Ultra), with claims to L1 or L2
- Aztec L2 (Mega), with claims to L1 or L2

### Example Payment Links

`https://zkpay.link/#t=<claim_type_id>&s=<secret>&vkh=<vkey_hash>`

`https://zkpay.link/#t=<claim_type_id>&s=<secret>&vkr=<vkey_hash_resolver_contract>&n=<note_identifier>&b=<block_height>`

# App Clip for Mega

- Max bundle size ~100MB (increased from iOS 17)
- Downloads SRS after App Clip opens

Universal payment links can be issued:

- On L1 (Ultra), with claims to L1 or L2
- On L2 (Mega), with claims to L1 or L2

# Example

- Mike and Niall split a $100 bill, and Mike holds funds only on Aztec L2.
- Mike creates a 50 USDC universal payment link on Aztec and binds it to
  `niall@zkpassport.id`.
- The Ultra app generates a Mega proof and creates a new Aztec L2 note. A burner account contract
  could hold the payment-link funds in escrow.
- Niall receives the link by email and opens it in Safari on an iPhone. Because the app is not
  installed, the link opens the fallback website.
- Niall selects a destination for the 50 USDC:
  - Ethereum L1 address
  - RevTag (via zkP2P)
  - Coinbase
    - IBAN and account number
  - WiseTag
    - IBAN and account number
- The website displays the payment-link information and offers an App Clip for the claim.
- Niall opens the App Clip and claims 50 USDC to an Ethereum L1 address. The App Clip generates a
  Mega proof, submits it to Aztec L2, and starts the L2-to-L1 withdrawal. The Ethereum L1 address
  receives the 50 USDC.

# Offramp Integrations and API Interoperability with ZK Compliance Proofs

This proposal adds a bank account as a payment-link destination. An App Clip would allow a claim
from Safari on iOS.

If a provider with banking integrations accepts ZKPassport compliance proofs, a claimant could
select an IBAN and account number as the destination.

The client would call an API endpoint with off-chain ZKPassport compliance and identity proofs,
including any required name and sanctions checks, plus the IBAN and account number. The endpoint
would return a unique Ethereum L1 address for USDC or EURC. After receiving stablecoins within the
configured limit, the provider would send the corresponding fiat amount to the bank account.

Ultra and other wallets could use this API for off-ramp transactions.

---

# Pay-to-email claim decision tree (email-only)

This is a **product/UX** decision tree for universal payment links when we focus only on **email
ownership** claims.

Key constraints (current):

- **Where proving runs**:
  - **iOS**: App Clip can be used, but may fail (unsupported iOS versions, memory constraints).
  - **Web (laptop/desktop)**: WASM proving is the fallback.
  - **Web (mobile browsers)**: Android mobile browsers can often run WASM proving due to higher RAM.
- **Gas**: the service can provide **a small amount of ETH** for L1 gas when required.
- **Onboarding**: an L1-issued link that funds zk.money must request a fresh Oxide SIPA for the
  recipient.

```mermaid
flowchart TD
  %% Common path: device -> proving -> destination selection.

  DEV{Device type?} -->|iOS mobile browser| IOS{App Clip supported and launches?}
  DEV -->|Android mobile browser| ANDROID[Web app with WASM proving on Android]
  DEV -->|Laptop or Desktop browser| DESKTOP[Web app with WASM proving on desktop]

  IOS -->|Yes| IOS_PROVE{Can App Clip run proving?}
  IOS -->|No| IOS_STOP[Cannot claim on this device]
  IOS_PROVE -->|Yes| DEST
  IOS_PROVE -->|No| IOS_STOP

  IOS_STOP -->|Open on laptop or desktop| DESKTOP

  ANDROID --> DEST
  DESKTOP --> DEST

  DEST{Where should funds go?} -->|zk.money L2| TO_L2
  DEST -->|Ethereum L1 address - exit| TO_L1

  %% Outcomes depend on link issuance source.
  TO_L2 -->|Source is L1 issued| L1_TO_L2[Claim on L1, then fund a fresh Oxide SIPA]
  TO_L2 -->|Source is L2 issued| L2_TO_L2[Claim on L2 to the recipient's zk.money account]

  TO_L1 -->|Source is L1 issued| L1_TO_L1[Claim on L1 to EVM address, optional top-up ETH for gas]
  TO_L1 -->|Source is L2 issued| L2_TO_L1[Claim on L2, then withdraw to an EVM address]

  %% Highlight the hard stop.
  classDef warn fill:#fff5d6,stroke:#caa24a,color:#1b1b1b;
  class IOS_STOP warn;
```

### Notes / follow-ups

- **Mobile web**:
  - If proving fails due to memory, the UX should quickly offer:
    - “Open on desktop to claim” (copy link / QR)
    - “Use iOS App Clip” (if iOS)
    - “Claim to L1 address” (if L1-issued; requires user to have a wallet)
- **Default destination**:
  - Using **zk.money L2** as the default keeps the claimed funds in the wallet's private balance.
    An L1-issued link must fund that destination through a fresh Oxide SIPA.
- **L2-issued links & non-iOS claimers**:
  - Android and desktop claimants use **WASM proving in the browser**.

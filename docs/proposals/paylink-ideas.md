---
title: Paylink Ideas
---
# New Ideas

> **Status: proposal / brainstorm — not yet built.** This document collects
> forward-looking ideas for the paylink and tagging system (universal payment
> links, auto-portal addresses, UltraTag, offramp integrations) plus a
> claim-flow UX decision tree. For what currently ships, see
> [`../paylink/paylinks.md`](../paylink/paylinks.md) and
> [`../bridge/stealth-bridge.md`](../bridge/stealth-bridge.md).

# Universal Payment Links

## Params

- Claim Strategy
- Claim Type ID
- Chain ID
-

## Claim Strategy

- UltraHonk Proof
- Mega Proof
- k1 signature
- r1 signature
- etc…

## UltraHonk / Mega Proof Strategy Parameters

- `vkey_hash` (fixed value in payment link)

OR

- `claim_type_id`
- `vkey_hash_resolver_contract` (instead of `vkey_hash`) a contract that resolves the
  `claim_type_id` to the latest `vkey_hash` for generating a proof against (allowing circuit
  upgrades).yeo

`vkey_hash` (or `claim_type_id` with `vkey_hash_resolver_contract`) could point to a circuit for
proving/verifying:

- Proof of Apple/Google email ownership (via ZK JWT)
- ZKPassport bound name (e.g. first name + last name, or “only Niall Cheetham can claim this payment
  link”)
- ZKPassport compliance proof (not from a sanctioned country/sanctions list)
- And/or any combination of these

## Payroll (and Payment Links)

Company Foobar Inc sends (via Gnosis Safe plugin, via Gnosis Business platform) an aggregate payment
of `$100,000` for 10 employee salaries (10x `$10,000`) ⇒ Create 10 payment links each bound to an
email (e.g. `niall@zkpassport.id`) and each email address receives an email with instructions on
claiming etc.

- Policy could restrict payment link recipient domain names to e.g. `zkpassport.id`

### Universal Payment Links can be issued on:

- Ethereum L1 (Ultra) for claiming to either L1 or L2; OR
- On Aztec L2 (Mega) for claiming to either L1 or L2

### Example Payment Links

`https://zkpay.link/#t=<claim_type_id>&s=<secret>&vkh=<vkey_hash>`

`https://zkpay.link/#t=<claim_type_id>&s=<secret>&vkr=<vkey_hash_resolver_contract>&n=<note_identifier>&b=<block_height>`

# Auto-sweep / Auto-shield / Auto-portal / Portal Deposit Address

- In wallet, user taps `Deposit / Add Funds` → Chooses from Coinbase withdrawal or Onramper
  - Generates an Ethereum L1 Address, e.g. `eth:0x01234..` for them to send funds to
  - User can now one-shot funds into Aztec L2 (via Coinbase withdrawal, Onramper, etc) by sending
    funds to this Ethereum address

What do we call these L1 addresses? **Auto-portal addresses**?

# UltraTag

- Two approaches to resolve UltraTag `@niallinio`
- Fixed address approach
  - Niall creates new auto-portal address (via Ultra mobile app UI)
  - Associate your ultratag (or email registry) to this address
    - Any funds sent here get automatically portalled to you on Aztec L2
- Stealth Address approach
  - Uses ENS Web2 endpoint lookup to resolve to **unique** Ethereum address (stealth address) each
    time
    - Similar to Fluidkey (`G * s * index`)
    - See:
      - https://docs.ens.domains/resolvers/ccip-read/
      - https://eips.ethereum.org/EIPS/eip-3668
      - https://docs.ens.domains/registry/dns/

## Noteworthy

**This same unique stealth address each lookup approach can ALSO be used for the Email Registry**

- Essentially [ENS CCIP](https://docs.ens.domains/resolvers/ccip-read/) but on for Aztec stealth
  address responses, e.g. `niallinio.obsidion.xyz`

# App Clip for Mega

- Max bundle size ~100MB (increased from iOS 17)
- Downloads SRS after App Clip opens

Universal Payment Links can be used

- On L1 (Ultra) for claiming on either L1 or L2; OR
- On L2 (Mega) for claiming to either L1 or L2

# Example

- Split $100 bill with Niall
- Mike only has funds on Aztec L2
- Mike creates 50 USDC (on Aztec) **Universal** Payment Link bound to `niall@zkpassport.id`
  - Mike creates new note on Aztec L2 by generating Mega proof (using Ultra app)
    - Could use burner account contract flow to escrow the payment link funds
  - Niall receives email with link
- Niall only using Ethereum L1
- Navigates to payment link URL received via email using Safari on iPhone
- Payment Link is a deep link, but because Niall doesn’t have the app it just shows the fallback
  website
- Niall chooses how to receive the 50 USD
  - Ethereum L1 address
  - RevTag (via zkP2P)
  - Coinbase
    - IBAN and account number
  - WiseTag
    - IBAN and account number
- Website shows payment link info, and allows using an App Clip to claim
- Niall opens App Clip and claims 50 USDC **to his Ethereum L1 address**
  - Generates Mega proof which gets sent to Aztec L2 to initiate L2→L1 portal
  - Niall gets 50 USDC on Ethereum L1 address

# Offramp Integrations and API Interoperability with ZK Compliance Proofs

This allows payment links to be claimed directly to a person’s bank account (as one of the options
on the payment link webpage, even claimable in Safari mobile thanks to App Clips)

If a provider with banking integrations (e.g. IBAN an account number transfers) accepts ZKPassport
compliance proofs as satisfactory, when someone claims a payment link, they could claim it directly
to their bank account.

They would call an API endpoint on this service, providing offchain ZKPassport compliance / identity
proofs (could include full name etc in addition to sanctions checks), as well as their IBAN and
account number, and the endpoint would return a unique Ethereum L1 address to send the USDC (or
EURC) to. Once they receive the stablecoins (up to a limit perhaps), then the same fiat amount would
be automatically sent to their bank account!

This API endpoint could be used not only by Ultra wallet, but other wallets for offramping too

---

# Pay-to-email claim decision tree (email-only)

This is a **product/UX** decision tree for universal payment links when we focus only on **email
ownership** claims.

Key constraints (current):

- **Where proving runs**:
  - **iOS**: App Clip can be used, but may fail (unsupported iOS versions, memory constraints).
  - **Web (laptop/desktop)**: WASM proving is the fallback.
  - **Web (mobile browsers)**: Android mobile browsers can often run WASM proving due to higher RAM.
- **Gas**: we can “Rabby-style” top up **a small amount of ETH** to pay L1 gas when needed.
- **Onboarding**: even if the user doesn’t have the iOS app installed, after claim we can bridge to
  a **deterministically-derived Obsidion L2 address**, so balance appears once the app is installed.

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

  DEST{Where should funds go?} -->|Obsidion L2 - auto onboard| TO_L2
  DEST -->|Ethereum L1 address - exit| TO_L1

  %% Outcomes depend on link issuance source.
  TO_L2 -->|Source is L1 issued| L1_TO_L2[Claim on L1 then bridge to deterministic Obsidion L2 address]
  TO_L2 -->|Source is L2 issued| L2_TO_L2[Claim on L2 to deterministic Obsidion L2 address]

  TO_L1 -->|Source is L1 issued| L1_TO_L1[Claim on L1 to EVM address, optional top-up ETH for gas]
  TO_L1 -->|Source is L2 issued| L2_TO_L1[Claim on L2 then withdraw or portal to EVM address]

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
  - For onboarding, defaulting to **Obsidion L2 (auto-onboard)** is nice because the app can be
    installed later and the balance appears automatically (deterministic address).
- **L2-issued links & non-iOS claimers**:
  - The practical path for Android + laptop is **WASM proving in the browser**.

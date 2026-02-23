## Pay-to-email claim decision tree (email-only)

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

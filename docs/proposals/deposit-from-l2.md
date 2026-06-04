---
title: Deposit From EVM L2s (Arbitrum/Base)
---
# Deposit From EVM L2s (Arbitrum/Base): Auto-Sweep → Bridge to L1 → Aztec

This document proposes an extension to the Obsidion relayer infrastructure that allows users to
deposit from **EVM L2s** (starting with **Arbitrum** and **Base**) with the same “CEX-style” UX:

- **User action**: send tokens to their **Obsidion deposit address** (same address on L1 + EVM L2s)
- **Relayers**: sponsor gas and automate bridging **L2 → L1 → Aztec**

The key enabler is **EIP-7702** (where available): the relayer can execute from the user’s deposit EOA
without the user holding native gas on that chain.

---

## Why this is compelling

- **One deposit address, many sources**:
  - Centralized exchanges (withdraw to the address)
  - On-ramps / wallets
  - Other EVM chains and L2s (send to the same address)
- **No “bridge UI” required**: users don’t need to initiate bridging; they just send funds.
- **Composable**: once funds arrive on L1, the existing Obsidion flow handles L1→Aztec.

---

## Preconditions & scope

### Chains

This design targets **EVM L2s that support EIP-7702 transactions** (or an equivalent mechanism that
lets a third party execute as the user’s EOA).

- **Initial targets**: Arbitrum + Base (largest EVM L2s; EIP-7702 activity is visible on public
  explorers as “authorizations” / 7702 tx data).
- **OP Stack**: expected to support in a future network upgrade; treat as “planned”.
- **Non-EVM L2s** (e.g. Starknet-style address schemes): out of scope for “same address everywhere”.

### Addresses

On EVM chains, an EOA address is derived from the same secp256k1 key material, so the **same deposit
EOA address exists on L1 and EVM L2s**.

---

## High-level architecture

On each supported EVM L2 we run an L2 relayer + a chain-specific policy contract (conceptually like
`BridgePolicy` on L1, but with “bridge-to-L1” logic).

```mermaid
flowchart LR
  %% Entities
  User["User / CEX / On-ramp"] -->|ERC20 transfer| L2EOA["L2 Deposit EOA<br/>same address as L1 EOA"]

  subgraph L2["EVM L2 (Arbitrum/Base)"]
    L2Relayer["L2 Relayer<br/>watches transfers"] -->|Type 0x04 / delegated call| L2EOA
    L2EOA -->|delegatecode executes| L2Policy["L2 BridgePolicy<br/>singleton"]
    L2Policy -->|approve + bridge| Router["Bridge Router<br/>Across / LiFi / Bungee / ..."]
    Router -->|bridged tokens| L1EOA["L1 Deposit EOA<br/>same address"]
  end

  subgraph L1["Ethereum L1"]
    L1Relayer["L1 Relayer<br/>existing"] -->|sweepToAztec| L1EOA
    L1EOA --> Portal[oxide TEEPortal]
    Portal --> Inbox[Aztec Inbox]
  end

  subgraph Aztec["Aztec L2"]
    Inbox --> Bridge["AssertedToken (vendored)"]
  end
```

**Important property**: the L2 policy should be designed so that **funds can only be bridged to
`address(this)` on L1** (i.e. the same deposit EOA address), preventing the relayer from redirecting
the destination.

---

## Security model (what must be enforced)

### Core invariants

- **Destination lock**: all L2→L1 bridges initiated by the policy must set:
  - **receiver on L1** = `address(this)` (the deposit EOA address), not an arbitrary address.
- **Router allowlist**: only approved bridge routers can be called.
- **Token allowlist**: only approved tokens (or token/route pairs) can be bridged.
- **Call-shape restrictions**: for router-style protocols (LiFi/Bungee), restrict calldata to
  tightly scoped “bridge-only” functions (or use purpose-built adapters).

### Failure / censorship properties

- If the L2 relayer is offline or censoring, **funds remain in the user’s deposit EOA** on that L2.
  The user can always self-recover by sending gas and bridging manually (or switching relayers).

### Risks introduced by generalized routers

Routers that support swaps + arbitrary execution can accidentally become “send-anywhere” primitives.
If you integrate them, it’s safest to:

- prefer **direct bridge contracts** or **narrow adapters** over generic “do everything” routers
- hardcode (or strongly validate) the **destination chain** (L1) and **receiver** (`address(this)`)
- enforce conservative **max fee / min received** rules to prevent griefing via extreme slippage/fees

---

## Onboarding / setup on an EVM L2

Unlike the L1→Aztec flow, L2→L1 bridging does **not** require storing a `recipientHash` (because the
L1 receiver is simply the same deposit EOA address). That means the L2 setup can be simpler.

At minimum, the user needs to authorize EIP-7702 delegation for the deposit EOA on that L2.

```mermaid
sequenceDiagram
    participant Wallet as Mobile Wallet
    participant L2Relayer as L2 Relayer Service
    participant L2 as EVM L2 (Arbitrum/Base)
    participant L2EOA as Deposit EOA (same address)

    Note over Wallet: Wallet has master secret key<br/>and derives deposit EOA key

    Wallet->>Wallet: Build EIP-7702 authorization for L2\n(delegate to L2 BridgePolicy)
    Wallet->>L2Relayer: Send signed authorization (and optionally policy/version)

    L2Relayer->>L2: Submit Type 0x04 tx (auth list)
    Note over L2: authorization_list processes first
    L2->>L2EOA: Set code = 0xef0100 || L2 BridgePolicy

    Note over L2Relayer: From now on, relayer can sponsor<br/>sweeps that execute as L2EOA
```

**Recommendation**: use **chain-specific** authorizations (i.e. bind to a chain id) rather than a
single “all chains” authorization, to limit replay surface.

---

## Deposit flow (end-to-end): L2 → L1 → Aztec

This is the main UX: user sends tokens on an EVM L2 to their deposit address; everything else is
automatic.

```mermaid
sequenceDiagram
    participant User as User / CEX / On-ramp
    participant L2EOA as Deposit EOA (on L2)
    participant L2Relayer as L2 Relayer
    participant L2Policy as L2 BridgePolicy (delegated)
    participant Router as L2→L1 Bridge Router
    participant L1EOA as Deposit EOA (on L1)
    participant L1Relayer as L1 Relayer (existing)
    participant Portal as oxide TEEPortal
    participant Inbox as Aztec Inbox
    participant Bridge as L2 AssertedToken (vendored)

    User->>L2EOA: Transfer tokens (e.g. 100 USDC)
    L2Relayer->>L2Relayer: Detect Transfer event to deposit EOA

    L2Relayer->>L2EOA: Call sweepToL1(router, token, amount, minOut, ...)
    Note over L2EOA: EIP-7702 delegated code executes<br/>as msg.sender = L2EOA

    L2EOA->>L2Policy: delegatecode
    L2Policy->>L2Policy: amount = token.balanceOf(L2EOA)
    L2Policy->>Router: approve + bridge(receiverOnL1 = L2EOA address)

    Note over Router: Bridge finalizes asynchronously
    Router-->>L1EOA: Deliver bridged tokens to same address on L1

    L1Relayer->>L1EOA: sweepToAztec(portal)
    L1EOA->>Portal: deposit(recipientHash, amount, predicateAuth)
    Portal->>Inbox: sendL2Message(...)
    L1Relayer->>Bridge: claim(recipient, amount, sharedSecret, leafIndex)
```

---

## L2 policy contract responsibilities (conceptual)

The L2 policy is a **shared singleton** that runs “inside” the user’s EOA via EIP-7702 delegation.
It should be intentionally less flexible than typical AA wallets.

Suggested responsibilities:

- **detect balances** and only act when `amount > 0`
- **approve** the chosen bridge/router for exactly `amount`
- **bridge to L1** with:
  - **receiver** fixed to `address(this)` on L1
  - **destination chain** fixed to L1
- optional:
  - enforce **min/max amounts**
  - enforce **max fee bps** and/or **min received**
  - emit events for observability (`SweptToL1(token, amount, router, ...)`)

---

## Operational considerations

- **Economics**:
  - the relayer pays gas on the L2 and on L1 (for the final sweep), but bridge protocols may also
    charge fees; enforce minimums to avoid subsidizing dust.
- **Monitoring & retries**:
  - L2 relayer should track a “bridge started → bridge finalized” state machine and retry safely.
- **Multi-chain**:
  - run the same watcher logic per-chain; keep policy addresses/versioning explicit per chain.

---

## Summary

With EIP-7702 available on a given EVM L2, Obsidion can extend “send to deposit address” UX to that
chain:

**L2 deposit EOA** (same address) → **sponsored L2 sweep + bridge-to-L1** → **existing L1 sweep-to-Aztec**.

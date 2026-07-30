# Overview

zk.money is a non-custodial private payments product on Aztec L2. It is built on Oxide, a permissionless, non-custodial protocol, independent of zk.money, made up of:

- Oxide
  - Core: a portal, L2 token, and enclave cosigning protocol to protect bridge/token operations
  - UX: mechanisms for smooth deposits to and withdrawals from the Core

Distinct from Oxide, zk.money is mainly:

- A UI (phone/web app) over Oxide and the features below
- An Aztec account contract
- A cryptographic scheme to hold a spending key in a passkey and derive a master secret key for the Aztec account
- An Aztec contract that holds (Oxide) assets for a named recipient ("Payment Links")
- A gas sponsorship scheme for transactions on Aztec
- A contact/event discovery mechanism (wrapper over XMTP)

This document proceeds in the following order:

1. Oxide protocol description
2. zk.money protocol description, including fee payment and recovery paths
3. Deployment and operations: the infrastructure Obsidion Labs will run, third-party dependencies, sanctions measures measures, fee subsidies, and the decentralization roadmap

# Oxide

This is an overview of the flow where Alice deposits funds for Bob, and Bob withdraws them.

```mermaid
  sequenceDiagram
      actor A as Alice (sender)
      actor B as Bob (recipient)
      participant Res as SIPA Resolver
      participant En as Oxide Enclave
      participant Re as Relayer
      participant Pr as Prover
      participant P as Portal (L1)
      participant Az as Aztec (L2)

      Note over A,Az: Deposit (SIPA Resolver + ENS-CCIP)
      A->>A: Type bob.zk.money in L1 wallet
      A->>Res: ENS CCIP resolve (on-chain registry reverts to offchain gateway)
      Res->>A: SIPA + recipientCommitment / recoveryAddress + resolution proof
      A->>P: Send USDC to SIPA (counterfactual create2)
      Res->>Az: On funded deposit, publish resolution — reminder note for Bob + public log
      B->>Az: Sync and find reminder note (else brute-force self-discovery by day/nonce)
      Re->>P: Deploy create2 + sweep() — relayer keeps tip, deposits remainder to Portal
      P->>Az: L1→L2 message (recipientCommitment, amount)
      B->>En: Claim deposit — prove L1→L2 message membership (folded into next spend)
      En->>B: Note signature — deposit nullifier added to requiredNullifiers
      B->>Az: Submit → deposit credited as a spendable private note

      Note over B,Az: Exit (tipped withdrawal)
      B->>En: Request L2 withdrawal signatures (burn + optional change)
      En->>B: NOTE + WITHDRAWAL signatures (anchorBlockHash, tips, randomness)
      B->>Az: Submit L2 withdraw tx — L2→L1 message + published withdrawal log
      Az-->>Re: Withdrawal log discoverable (processors / provers listen)
      B->>En: Request L1 finalisation co-signature (after inclusion, over archiveRoot)
      En->>B: WITHDRAWAL_FINALIZED co-signature
      Pr->>P: Submit epoch proof → message consumable (~3-50 min) — earns prover tip
      Re->>P: Processor finalises via Pool — Outbox + co-sig + proven-archive + replay checks — earns processor tip
      P->>B: Release amount − tips (Bob may self-finalise directly when no processor tip)
```

## Oxide Roles

All roles are permissionless and non-custodial; anyone may fulfill any of them. Users choose who they interact with.

- **Users (Alice, Bob):** hold an Aztec Account. Oxide makes no assumptions about its implementation.
- **SIPA (Segregated Incoming Payment Address) Resolver:** Provides a trustless lookup from an ens name (e.g. bob.zk.money) to a SIPA via to the **ENS CCIP / CCIP-Read (EIP-3668) spec.** Notifies the user and relayers when a payment arrives. The Resolver never holds funds and cannot redirect deposits: the sender can verify each resolution, and recipients hold the shared secret that lets them derive and scan their own SIPAs without it.
- **Oxide Enclave:** provides second-factor authorization for token operations (deposit, transfer, withdrawal). Anyone can register an enclave on the portal contract. An enclave never receives a user's spending key, and must run the exact software version (PCR0) the portal pins, so even a malicious operator cannot authorize an invalid operation.
- **Relayer:** monitors L2, submits L1 transactions, and pays fees so users get a smooth experience. A relayer acts only on a user's signed intent — the signature binds destination and amount, which cannot be altered — and the role needs no special access or information.
- **Prover:** Generic prover of Aztec blocks. May also watch onchain activity for a chance to earn a tip by proving blocks earlier than the protocol requires, giving transactions faster finality.

## **Main Oxide Contracts**

- **Portal (L1):** deposits, exit payouts, enclave registry.
- **SIPA Contract (L1):** Receives ERC20 tokens on deposit; hands its balance to the Pool when swept.
- **Pool (L1):** routes swept deposits into the Portal, swaps input stablecoins to BOLD, holds the per-token deposit fee / minimum tip configuration, pays relayer tips, and is the only caller allowed to submit tipped withdrawals and drain accrued processor/prover tips from the Portal's escrow. Never holds user funds.
- **Subsidy Manager (L1):** reward policy plus a subsidy reserve; tops up relayer and prover rewards beyond user-funded tips/fees, for both deposits and withdrawals. Anyone can deploy one.
- **Asserted Token Contract (L2):** rollup state; private notes with Enclave signatures; emits events for L2→L1 messaging and exit relay pickup.

All Oxide contracts are immutable and non-upgradeable: no party holds admin, pause, or upgrade rights over them. The portal's only configuration step is its one-time PCR0 initialization, which Obsidion Labs performs at deployment (see Censorship Risks below). If the rollup a portal connects to stops being canonical (as decided by the Aztec Network's decentralized governance), anyone may "disconnect" the portal, allowing withdrawals directly from the rollup without an L2→L1 message.

## Oxide Supported Assets

For simplicity at launch, the portal smart contract will only hold user funds in BOLD. The deposit layer accepts USDC or USDT, swapping them to BOLD on entry through the Curve protocol; the depositor pays swap fees and slippage.

Supporting other assets requires deploying and initializing a new portal.

## Oxide Transaction Limits

Each deposit, transfer, and withdrawal must stay below the $2,500 cap. The portal contract enforces this on L1 for deposits and withdrawals.

A global deposit rate limit of $50k/day caps how fast funds can enter, even when spread across many deposits. It works as a token bucket in the portal contract: deposits draw down a shared $50k capacity that refills continuously at the daily rate, and a deposit that exceeds the remaining capacity reverts. There is no daily reset and no per-address accounting.

These caps are a launch safeguard: they bound the impact of the dual-compromise scenario described under Loss of Funds below. They should relax as the system becomes more secure, including through decentralization (see Decentralization Roadmap); higher per-user caps through ZKPassport-based personhood sanctions checks (over and above Ethereum wallet sanctions checks that will be implemented) are also under consideration.

Changing the limits requires deploying and initializing a new portal and users opting in to migrate their assets to that.

## Oxide Core Protocol Description

Oxide is built on AWS Nitro Enclaves for soundness and resilience against vulnerabilities in the underlying Aztec proving system.

Oxide's core consists of:

- an L1 smart contract that acts as portal between Ethereum and Aztec
- an L2 Token contract that represents the portaled asset on Aztec
- a handshaking subprotocol that allows a user to request an enclave to authorize a request

The protocol works by having the user simulate the Aztec transaction they intend. This simulation produces inputs, such as deposits from Ethereum to claim or existing notes on Aztec to spend, and outputs, such as new notes to create or withdrawals to send to Ethereum.

The user sends these inputs and expected outputs to an enclave of their choice, which verifies the inputs against Aztec state. For spent notes, it verifies a prior enclave's signature over the note and that the transaction that created the note appears in Aztec state. For deposits, it verifies an inclusion proof of the L1→L2 message. After checking conservation of value, the enclave signs the outputs. Those signatures travel with the created notes and become the "prior enclave's signatures" in later transactions. If Aztec suffers a liveness failure, users can exit directly to the Ethereum portal. See https://github.com/aztec-labs-eng/oxide/blob/main/DESIGN.md for a technical description of the Oxide protocol.

### Censorship Risks

Oxide is permissionless and non-custodial. Anyone can run an enclave and register it on the portal, preventing an operator from censoring a user.

Registration requires producing a proof, verified by the Oxide portal on Ethereum, that the enclave is a genuine AWS Nitro Enclave running the "correct" version of the Oxide protocol.

"Correctness" means the enclave must have the same PCR0 as the reference implementation in https://github.com/aztec-labs-eng/oxide at the time the protocol is deployed (a commit hash will be provided). The PCR0 also includes the contract addresses and chain IDs on both Ethereum and Aztec.

Any number of enclave operators may register. The portal allows the PCR0 to be set only once — Obsidion Labs does this at deployment — and it is fixed thereafter. So the protocol is immutable after initialization: how the enclave operates, the asset, and the Aztec and Ethereum portal contracts cannot change.

AWS can disable any account running an Oxide enclave.

### Loss of funds

By design, a malicious enclave operator cannot steal or spend user funds, because the user never sends the required "spending key" to the enclave.

The portal's soundness trust model requires both a critical soundness bug in the Aztec network and a compromise of the Oxide protocol through either:

1. AWS conspiring against the protocol by issuing an attestation that an enclave is running the expected PCR0 when it is not.
2. An attacker extracting the private key that the enclave uses to attest to transaction validity.

If both Aztec and Oxide are compromised, a malicious actor could generate a fraudulent Aztec transaction that withdraws all funds from the portal.

Because this requires compromising two independent systems, the risk is low. If AWS Nitro Enclaves or Oxide are deprecated and no enclaves are available, the portal will not function.

### Privacy Risks

An enclave receives a user's `NullifierHidingKey`, derived from their Master Secret Key, to validate the user's request. A key the enclave generates at startup encrypts all messages between the user and the enclave, so a malicious operator cannot read or tamper with them.

Privacy depends on whether an enclave operator can monitor or interrogate the TEE to build "fingerprints" of users and link them to identities. The operator could watch the requesting IP address, the size and timing of requests, or extract the key the enclave uses to decrypt them.

Because registration is permissionless and the enclave code is open source, users uncomfortable with this risk can point the zk.money app or Recovery Path at an enclave they provision, register, and operate themselves.

To run an Oxide enclave, a user can:

```bash
git clone <https://github.com/aztec-labs-eng/oxide> && cd oxide
./deploy/operator/up.sh --version v4 --aws-profile $PROFILE_ALIAS --l1-key $K
```

## Oxide Name Registration and Resolution

Users can register a handle with a public, onchain Registry, which grants them the `<handle>.zk.money` ENS name. The user can control the following with a P-256 signature:

- Where they receive funds within Aztec
- What version of Aztec they're using
- A public key used to receive messages via XMTP
- The address of the Resolver senders should use to derive a SIPA

Their SIPA Resolver resolves username.zk.money to a unique L1 address using an ENS CCIP resolver and a cryptographic protocol similar to EIP-5564.

Resolvers notify users that one of their SIPAs has received funds by creating a note for them on Aztec. This note is purely a notification: it does not encode, represent, or substitute for the transferred value. Recipients share a secret with their Resolver, so they can scan for pending deposits themselves, deriving the SIPAs their Resolver would generate and checking whether any hold a balance.

## Oxide Deposit Flow with UX Layer

Suppose Alice is sending funds on L1 to bob.zk.money. She receives a SIPA for Bob from Bob's Resolver. When Alice sends funds to the SIPA, Bob's Resolver publishes the information a Relayer needs to:

1. Deploy the SIPA contract
2. Sweep the funds into the Oxide Portal
3. Collect a tip

When funds are swept into the Portal, it sends an L1→L2 message to Aztec whose content encodes the recipientCommitment (hiding the recipient via the secret shared with the Resolver) and the public amount. No party can redirect or freeze funds at any point, and no intermediary takes custody: funds move from the sender to the SIPA contract to the Pool to the Portal entirely within L1 contracts.

Sweeps route through a Pool contract, which swaps USDC/USDT to BOLD when needed and sets two independent per-token amounts:

- a **deposit fee** (fixed, [$0.20]): deducted from the deposited amount; the sender's flat cost.
- a **minimum tip:** what the pool pays the Relayer on L1, in the swept token, for submitting the sweep.

The fee is the pool's income and the tip is the Relayer's payment. Decoupling them lets a subsidy support relaying: the fee funds the tip first, and a subsidy manager chosen by the Resolver covers any shortfall (the same mechanism as tipped withdrawals). A pool with fee = 0 makes depositing free for senders, with the subsidy manager paying the entire tip.

Alice or Bob can also perform these actions themselves (e.g. via Recovery Paths, detailed below), collecting the tip and paying only ETH gas: the Relayer exists for UX only and provides no privacy benefits for deposits. If Alice sends unsupported tokens, Bob can recover them from the SIPA contract.

## Oxide Withdraw with UX Layer

A user submits an L2 withdrawal transaction specifying the destination address, amount, and two user-funded tips, taken from the amount at settlement:

- a **processor tip:** pays whoever submits the L1 transaction that finalizes the withdrawal (typically a Relayer). A subsidy manager tops this up to cover the relayer's gas plus a fixed profit ($0.10), but only for withdrawals whose tip is at least that fixed profit. Below the threshold the withdrawal draws no subsidy and relies on a relayer willing to run it at a loss, or on the user self-finalizing.
- an optional **prover tip:** pays an Aztec Network prover to submit a partial epoch proof early, cutting the wait for the withdrawal to become consumable from ~50 minutes to ~3 minutes.

The transaction emits an event any Relayer can observe. This is a public broadcast: the user does not pick a specific relayer.

Relayers watch for these events and act when the processor reward covers their costs. A relayer gets the enclave's L1 co-signature over the withdrawal's public inputs and waits for the L2→L1 message to finalize. Once finalized, the Relayer submits an L1 transaction through the Pool: the Portal releases amount − tips to the user's chosen address and pays the tips out of its escrow — the processor tip to the finalizing Relayer, the prover tip to the prover whose proof made the withdrawal consumable.

As with deposits, tips can be subsidized: a Subsidy Manager can top up processor and prover rewards above the user-funded tips, keeping relaying profitable while the user's cost stays low or zero.

Relayers are non-custodial: the destination and tips are bound into the user's signed withdrawal, so a relayer cannot change or control where funds go.

Anyone can run a relayer. If no relayers process the withdrawal, the user can finalize it themselves (e.g. via Recovery Paths, detailed below), paying only ETH gas — directly against the Portal when the processor tip is zero, or through the Pool (collecting their own tip back) otherwise.

# zk.money

## **Accounts**

Users create an account using a WebAuthn passkey that supports the PRF extension, registered with `zk.money` as the Relying Party.

The passkey creates a credential that holds two non-extractable secrets:

- A P-256 keypair that authorizes transactions within zk.money.
- An hmac-secret, used with the PRF to derive the "master secret key" of the Aztec account contract (for encryption, spending, and recovery) and the key that encrypts messages sent over XMTP in the app.

Key derivation from the hmac-secret and PRF works as follows:

```bash
slot = pickPrfSlot(passkey_provider_aaguid)  # fails closed on unrecognized providers
msk  = Fr.fromBufferReduce( PRF(hmac-secret, slot) )
nsk_m,ivsk_m,ovsk_m,tsk_m = deriveKeys(msk)

xmtp_identity_scalar = SHA256("OBSIDION_XMTP_SIGNING:" || msk) mod n
xmtp_db_key = Poseidon2WithSeparator([msk], "xmtp-store")
```

`deriveKeys` and `Fr.fromBufferReduce` are defined in https://github.com/AztecProtocol/aztec-packages. Different passkey providers apply the WebAuthn PRF contextualization step differently, so the wallet requests two salt slots in one ceremony and binds to whichever slot matches. An unrecognized provider fails closed rather than risk a wallet the browser could never reproduce.

Any authenticator that supports PRF works. Recommended providers are Apple's native implementation or 1Password, which sync across devices for easier account recovery. Security-conscious users can also choose YubiKey 5 keys.

## Account Registration

Downloading the app registers the user's tag with the Oxide Registry on L1. This transaction is sponsored.

## Payment Links

The sender creates a payment link that any recipient can claim, even without the app. Today the link can be bound to an email address or claimed by anyone holding the link (bearer). X handle and passport binding are planned post-launch.

The app makes an L2 transaction (an Oxide transfer), sending funds to an escrow-like contract on L2. The claimant can take the funds only by proving ownership of whatever the link is tied to.

The recipient can open the link in any browser. They see two options: claim to an L1 Ethereum address (via an Oxide withdrawal), or claim privately to L2 (via an Oxide transfer).

On iOS, the link can open in an app clip. Claiming to L2 requires downloading the app through a deep link.

```mermaid
flowchart TD
    A[Sender creates payment link]
    B[Recipient opens link]
    A --> B --> D[Claim to L2]
    B --> E[Claim to L1, triggers exit]
```

## Payment Requests

A payment request is the reverse of a payment link. The requester asks to be paid a set amount, by contact or by shareable link. A request carries no funds and needs no contract. It is off-chain metadata that reuses the existing L2 send.

The requester creates a request addressed to a contact via XMTP, or as a shareable link. The payer opens it and sends a normal L2 transfer for the requested amount. Once the transfer lands, the requester's request flips from pending to fulfilled.

A link-based request can be paid by anyone who opens it, not only a saved contact.

```mermaid
flowchart TD
    A[Requester creates request via contact or link]
    B[Payer opens request]
    A --> B --> C[Payer sends L2 transfer]
    C --> D[Requester sees fulfilled status]
```

## Pay to Handle (L2)

For Alice to pay bob.zk.money with funds she holds on Aztec, she must first send Bob a contact request via XMTP.

The app looks up the handle's XMTP public key in a public registry on L1 (part of the Oxide UX/Resolver layer) through an L1 RPC node, then sends an XMTP message.

At the same time, Alice submits an L2 transaction (an Oxide transfer) to pay the Aztec address listed in the registry.

The recipient can accept the payment connection from the XMTP message and sees the funds in their account immediately.

```mermaid
flowchart TD
    A[Sender looks up @bob in registry]
    B[Sender sends XMTP message with TXHash]
    C[Sender sends Aztec tx with private USDC payment]
    D[Recipient receives XMTP message and adds sender as contact to discover payment]
    A-->B
    A-->C
    C-->D
    B-->D
```

## Cancel

If a transaction is taking too long to confirm, the user can cancel it. Cancel submits a competing transaction that reuses the same nonce as the original, so only one of the two can be mined. The user pays gas for the cancel.

# Recovery paths

The combined system must survive four failure modes to count as non-custodial. Two converge on the recovery kit. The other two are protocol-level: passkey sync handles app loss, and permissionless enclave registration handles operator downtime.

```mermaid
flowchart LR
    F1[Enclave unavailable] --> R1[Register New Enclave]
    F2[Site down] --> R2[Permissionless deposit and exit via local recovery kit]
    F3[App removed] --> R3[Use recovery kit or manually install Android APK]
    F4[Relayer down] --> R4[Permissionless deposit and exit via local recovery kit]
```

The recovery kit is a self-contained static web bundle plus helper scripts, distributed as a reproducible, checksummed release artifact so it outlives the services it replaces. It needs no app, wallet, or live Aztec node — only an L1 RPC and a snapshot of the rollup state at the point of failure.

Running it requires basic command-line knowledge and Chrome, on Linux, macOS, or Windows: a local server serves the bundle, and Chrome is launched with certificate checking disabled so it resolves localhost to the zk.money domain and can access the user's passkey.

# Deployment and Operations

Obsidion Labs Limited, an entity incorporated in the BVI entity, will launch and operate zk.money, acting through a sole BVI director. Obsidion Labs Limited is also developing and operating ZKPassport, zero-knowledge based privacy preserving compliance tooling. The decision to launch from Obsidion Labs Limited was driven primarily by operational ease of combining ZKPassport and zkmoney at the right time. At launch, Obsidion Labs Limited will own and maintain every operational asset: the zk.money domain and DNS, the Apple developer account, npm publishing admin, the Vercel account, the GitHub organisation, the AWS account, and the deployment and initialization wallets. Aztec Labs will perform contracted maintenance and marketing under a services agreement, under the sole direction and discretion of Obsidion Labs Limited, deploying through GitHub Actions, but ownership and authority sit with Obsidion Labs Limited.

## Infrastructure Obsidion Labs Will Run

- **Default Oxide role operators:**
  - a SIPA Resolver
  - an Oxide Enclave, running on AWS Nitro
  - a Relayer, which will incorporate address screening by TRM
- **Contract deployment:** the Oxide contracts deploy from an Obsidion Labs Ethereum wallet, including the portal's one-time PCR0 initialization. After that step, no party — Obsidion Labs included — holds admin, pause, or upgrade rights over any contract.
- **Clients and distribution:** the iOS app (built in CI and submitted to the App Store), the web frontend (deployed to Vercel), the SDK and other npm packages, and the local recovery kit.
- **Supporting infrastructure:** metering for the sponsored Fee Payment Contract, and the zk.money website, which is marketing-only — no transactions start from it.

Users can provision, register, and select their own SIPA Resolver, enclave, and relayer in the app's settings without any cooperation from Obsidion Labs; none of these roles can move, redirect, or seize user funds. Obsidion Labs also expects Aztec Labs to run a prover that watches for tips from expedited proving.

At launch, there should be at least 1 other entity running a Relayer with whom Obsidion Labs will compete.

## Third-Party Dependencies

- **AWS Nitro Enclaves:** software TEEs that run Oxide enclaves. An enclave attests to its PCR0, proving it runs particular software on genuine AWS hardware; the portal verifies this proof on L1 when an operator registers. Every token operation requires a signature from a registered enclave. Obsidion Labs pays AWS for the default enclave; anyone hosting their own enclave pays their own AWS costs.
- **Aztec Network and the AZTEC token:** sequencing and proving of L2 transactions. L2 transaction fees are paid in AZTEC; Obsidion Labs covers them for users via the funded Fee Payment Contract.
- **Ethereum L1:** settlement and data availability for Aztec; escrows deposited funds and hosts the SIPA contracts and Resolver registry. Relayers pay L1 gas in ETH, recouping it via per-deposit and per-withdrawal tips (subsidized by Obsidion Labs at launch); in future, users will pay, or have a set number of transactions included in their plan.
- **Apple App Store:** mobile app distribution, relevant at install and on every update. Obsidion Labs pays for the Apple Developer Program. Apple can reject, delay, or pull the iOS app; the recovery paths outside iOS (see Recovery Paths) and the planned Android app mitigate this.
- **GitHub and GitHub Actions:** source of truth for code, plus CI/CD for building the app and packaging and deploying all binaries and infrastructure. Obsidion Labs pays the vendor subscriptions. Whoever controls these surfaces controls what code reaches end users.
- **Domain registrar and DNS (AWS):** web access to the zk.money website. Obsidion Labs pays the registrar fee. A DNS takedown of zk.money is possible but low-impact, since no transactions occur from the website.
- **TRM address screening:** sanctions screening of Ethereum addresses on deposit and withdrawal, enforced by the Obsidion relayer declining to act for high-risk addresses. Obsidion Labs pays the API subscription for its relayer; anyone running their own relayer pays their own costs and chooses what screening, if any, to apply.

## Software Supply Chain

While the contracts are immutable, the client supply chain is not: compromise of the app store account, npm publish admin, Vercel deployment, GitHub organisation, deployment wallets, or zk.money domain could push malicious updates that drain users despite immutable contracts — for example, by tricking them into signing a malicious transaction. The mitigations are the open-source codebase, the local recovery kit, and the permissionless role registries, which together let users bypass every Obsidion-operated surface.

## Sanctions Measures and Caps

- **Geoblocking** at the frontend and service level for sanctioned jurisdictions — Iran, North Korea, Cuba, and the Crimea, Donetsk, and Luhansk sub-regions of Ukraine — plus the UK and New York State.
- **Address screening:** Ethereum addresses are screened for sanctions status (directly sanctioned addresses only) during deposit and withdrawal actions, offchain, by the Obsidion relayer. The relayer can decline to act on a failed screen, but it cannot block the transaction outright: relaying is permissionless and users can perform it themselves, so a declined transaction is a refusal of service by one provider, not a protocol-level freeze.
- **Transaction caps**, described under Oxide Transaction Limits above, as a default safeguard.

## Fees and Subsidies

Before its components are fully disintermediated, zk.money charges no fees beyond the relayer tips that reward permissionless relaying, and the Obsidion relayer will not run at a profit.

As promotional expenses, Obsidion Labs intends to:

- cover the processor tip for deposits and withdrawals above the minimum;
- cover the first N months of L2 transaction fees via a funded Fee Payment Contract (FPC), metered at 100 free transactions per day per device and linked to an app attest proof;
- offer initial balances and a referral program.

After the promotion period, users will sign up for an annual subscription to keep their handle. The subscription includes fee coverage, and the promotional subsidies fold into it.

## Decentralization Roadmap

- **Android app:** halves app-store platform risk (both Apple and Google would have to block the app), and raw APK installs make Android the ultimate decentralized frontend.
- **Support other TEE types:** reduces deplatform risk from AWS. Other cloud providers have similar platforms (Google, Microsoft).
- **Onchain website:** an ERC-5219-style website lets a smart contract serve the site at a known ENS name. Only Brave supports this today, and passkeys do not fully work there, so it is a larger undertaking.
- **Ecosystem access to the portal:** the portal opens to the ecosystem in v5, allowing multiple independent frontends to use the underlying Oxide system. Users can migrate their funds to a different frontend of choosing.
- **Canonical bridge:** once the product proves its market fit and the Aztec Network rallies around it, a sequencer-launched canonical bridge could replace Obsidion Labs as the bridge launcher, after which transaction limits would relax.

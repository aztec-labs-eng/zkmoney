---
title: Trust assumptions
---

# Trust assumptions

What the wallet assumes rather than defends against. A bug, audit finding or security report whose trigger needs one of these assumptions to fail is out of scope. Cite the IDs in triage evidence.

## TA-1 L1 and L2 endpoints are trusted

The wallet trusts its L1 RPC and L2 RPC endpoints. Each is either the wallet's default or one the user explicitly and knowingly set in place of it. If a default becomes unreachable, the user can always set their own instead. Nothing else can change an endpoint; any way to do so is a security bug.

## TA-2 The operator's build and config profile are trusted

The wallet trusts the build it runs and the config profile it loads, including the default endpoints and the deployment the profile names. The profile comes only from the URL the build names, or from one the user explicitly sets in its place. Nothing else can change the profile the wallet loads; any way to do so is a security bug.

The features document beside the profile is trusted the same way, including the bridge endpoints and contracts it names. Its URL derives only from the profile's. It cannot change anything the profile pins, and it names Oxide contracts only through Oxide features of the profile's pinned deployment.

## TA-3 The user's device is trusted

The wallet trusts the device it runs on: its operating system, browser, browser extensions and passkey authenticator. A finding that needs malware, a malicious extension or access to the unlocked device is out of scope. Other websites, and any link, paylink or message the user opens, are not trusted.

## TA-4 The Oxide periphery's services and owners

zk.money owns the Oxide periphery: the resolver, the relayers, the SIPAs, the subsidies and the forwarding table. These assumptions came with it from Oxide's [trust model](https://github.com/aztec-labs-eng/oxide/blob/main/engineering-design-docs/trust_model.md), which keeps the assumptions of the bridges.

- Resolver operators are trusted only for the liveness of name resolution. They do not broadcast or announce funded SIPAs. The recipient wallet finds its SIPAs with its own key and broadcasts their sweeps.
- A depositor accepts the resolver-selected SIPA configuration of an otherwise valid resolution by funding the address. The address commits to the pool, the pinned fee, and the routing. Proof, identity, recovery-key, and address-binding checks in the resolver are not part of that acceptance.
- Resolver deposits retain a recovery path.
- A deposit sent to a SIPA address on another EVM chain stays recoverable with the account bootstrap key.
- Current CCIP deposit addresses are resweepable.
- Owners are trusted to set subsidy fees and gas ceilings safely.
- Operators must set safe log-scan windows.
- Relayers are untrusted and protect their own profit.
- Sender RPC nodes can link SIPAs to recipients.
- The party that chooses an Aztec node or a snapshot trusts it to serve honestly, and not to leak information about the queries made (e.g. what IP, timing of individual requests etc.),
- TEE proxies can deny service but cannot forge signatures.
- The forwarding-table owner cannot change a token and fees that the table already lists.
- The forwarding-table owner is trusted to choose the values for stuff it lists later. Funds that wait at a SIPA address for an unlisted token or intent get the terms that the owner lists later.
- The forwarding-table owner can change the fee recipient at any time, also for a SIPA that is funded but not swept yet.

## Privacy, supply chain, and economics

- Sealed channels hide content, not message length.
- The token is not autonomously composable.
- Lockfiles pin npm package bytes.
- Package signers are trusted build inputs.
- Enclave code is a second authorization layer.
- Prover-tip competition is currently low.

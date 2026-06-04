---
title: App-Level Verification Requirements (Granular Sender Gating)
status: proposal
---

# App-Level Verification Requirements (Granular Sender Gating)

> **Status: proposal.** Configurable, account-level rules that require an incoming sender to
> present credentials before a transfer to the recipient can complete. The protocol permits any
> sender→recipient transfer; the *application* layer enforces who the recipient is willing to
> receive from. This is a new, opt-in layer — not the old mandatory "verify identity" flow being
> removed in [ULT-47](https://linear.app/aztec-labs/issue/ULT-47).

## Motivation

In a privacy protocol the recipient often cannot tell who sent them funds. The V5
constrained-delivery / handshake-registry direction makes this sharper: a recipient can receive
funds *without the sender knowing the recipient's address beforehand, and without the recipient
knowing the sender*. That is a powerful feature and a compliance red flag — receiving value from a
sanctioned or unknown party, with no ability to refuse or attribute it, is dangerous for end users.

Today's defense is incidental: because the V4 note tag is derived from a shared secret that
includes the sender's address, the recipient must already know the sender. The recipient's
transaction history therefore shows a real name when the sender chose to disclose one. We should
not rely on a protocol-derivation accident for this — we should make it an explicit, configurable
policy the user controls.

## Two-layer model

- **Protocol layer** — permissive. Allows any transfer; imposes no identity requirement. This
  stays as-is.
- **Application layer** — restrictive and configurable. Before surfacing or accepting an incoming
  transfer, the app enforces the recipient's declared requirements on the sender. Different
  recipients (and potentially different contexts) can set different bars.

Keeping enforcement at the app layer means each deployment — and ultimately each user — picks its
own policy without the protocol having to encode jurisdiction or KYC logic.

## Verification tiers

Requirements are graduated. A recipient declares the minimum tier a sender must satisfy.
Illustrative ladder:

1. **None** — accept from anyone (protocol default).
2. **Attested app / app-attest** — sender proves they are a genuine app instance (see
   [ULT-56](https://linear.app/aztec-labs/issue/ULT-56)). Filters bots and dusting without
   revealing identity.
3. **ZK passport verified** — sender holds a ZkPassport-verified account, with no personal data
   disclosed beyond the proof of validity.
4. **ZK passport + attributes** — sender additionally discloses specific fields, e.g. first name,
   last name, country.

Higher tiers obligate the sender to provide more before the transfer can succeed. When attributes
are disclosed (tier 4), the recipient sees them in their incoming transaction history — the same
surface that today shows a disclosed name.

## How enforcement works

- The recipient's policy is part of their account configuration (and belongs in the settings
  revamp, [ULT-58](https://linear.app/aztec-labs/issue/ULT-58)).
- A sender attempting a gated transfer must attach the required credential/proof (app-attest
  assertion and/or ZkPassport proof) alongside the transfer or contact request — the same channel
  used for message/contact requests over XMTP.
- The recipient app verifies the attached proof against the declared tier before accepting the
  note (or before showing the request). Failing the bar means the transfer is ignored/declined at
  the app layer.

### A constrained identifier is required to filter at all

Even a recipient who does *not* want a passport or a full address still needs **some constrained
identifier** bound to the sender in order to filter that sender out later (block, report, refuse
future funds). A bare unconstrained hint is not enough: if a sender can claim an identifier they
don't own, filtering is meaningless. The minimum viable form is something like a *constrained* hash
of the sender's address (or an equivalent in-circuit assertion), so the recipient can reliably
attribute and exclude a counterparty. Ideally this references the L1 account registry entry so the
identifier is stable across renames and migrations.

## Relationship to existing work

- **[ULT-47](https://linear.app/aztec-labs/issue/ULT-47) — Remove verify identity from UI.** That
  removes the old, mandatory verify-identity surface. This proposal is the opposite shape: an
  *optional, recipient-configured* gate. They are not in conflict — the old flow goes, this
  configurable layer is new.
- **[ULT-56](https://linear.app/aztec-labs/issue/ULT-56) — App-attest assertions on XMTP
  messages.** Supplies tier 2 (proof of genuine app instance) and the attachment mechanism.
- **[ULT-16](https://linear.app/aztec-labs/issue/ULT-16) — Message Requests.** The screening
  surface where gated requests are accepted or rejected.
- **[ULT-58](https://linear.app/aztec-labs/issue/ULT-58) — Settings revamp.** Where the per-account
  policy is configured.
- **L1 account registry** ([`L1 Account Registry.md`](../account/L1%20Account%20Registry.md)) — the
  source of the stable, constrained identifier filtering depends on.

## Open questions

- Where does the policy live, and is it private? A publicly readable policy leaks intent; a private
  one needs the sender to learn the bar before attempting.
- How does a sender discover the recipient's required tier ahead of a transfer without a round trip
  that itself leaks metadata?
- What is the minimal constrained identifier that supports filtering without forcing address
  disclosure, and can it be proven in-circuit against the registry?
- Jurisdictional defaults: which tier, if any, should be the app's default for new accounts versus
  left entirely to the user.

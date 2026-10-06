---
title: Signed registration terms and waitlist-gated entry
description: >-
  Operator-signed {fee, minDeposit} terms replacing the binary fee waiver, and wallet entry gated
  on campaign admission
status: Implemented on this branch; docs lockstep lands with the sipa/6 docs layer
---

# Signed registration terms and waitlist-gated entry

Three flow changes over the remove-x stack (registration-fee.md), reconciled with the ULT-727
admission stack. The registration docs are rewritten in the sipa/6 docs layer; this file carries the
deltas so that rewrite can absorb them.

## 1. Signed terms replace the fee waiver

The binary `FeeWaiver(nameHash, owner, nonce, deadline)` becomes `SignedTerms(bytes32 nameHash,
address owner, uint256 fee, uint256 minDeposit, uint256 nonce, uint256 deadline)`: an operator
signature that DEFINES the schedule instead of only zeroing the fee. Enforcement is unchanged in
kind — on-chain, in `RegistrationController` (the payment-policy contract split out of
`AccountRegistry` on oxide's `feat/registration-terms-split`):

- Terms present and valid: `routing.fee = terms.fee`, `floor = terms.minDeposit + terms.fee`. The nonce burns on success; `TermsApplied` is emitted.
- Terms present but invalid (expired, spent nonce, wrong signer): revert. Never a silent fallback.
- Terms absent (empty signature): the immutable `REGISTRATION_FEE` / `REGISTRATION_MIN` schedule — the no-server escape hatch for permissionless self-registration.

A reduced grant signs the relayer's sweep fee as its fee (`_checkPayment` rejects any fee below `SIPABase.depositFee()`, so a fee never signs away to 0); the minimum is server policy. Terms stay in `proofs`
(outside the `intentHash`), so a re-issue never moves the deposit address. EIP-712 domain:
`("Oxide RegistrationController", "1")`, verifyingContract = the controller (NOT the registry,
which stays the NameClaim's domain). The proofs tuple's third element is `(uint256 fee, uint256
minDeposit, uint256 nonce, uint256 deadline, bytes signature)`. Worst-case broadcast payload grows
1088 → 1152 bytes; the `[Field; 40]` frame (1240 B) holds it, no Noir change.

**account-service** (`packages/backend/account-service`): `/domain/sign` responses carry `terms`
whenever `OXIDE_REGISTRATION_CONTROLLER` is configured — the reduced schedule
(`ACCOUNT_REGISTRATION_EARNED_MIN` required with the contract set, `ACCOUNT_REGISTRATION_EARNED_FEE`
optional and defaulting to the registration sweep fee) while the `ACCOUNT_FREE_WAIVER_MAX` cap has
room, the standard one (`ACCOUNT_REGISTRATION_FEE/MIN`, required with the contract set) after. The
waiver ledger becomes the terms ledger (`terms_grants`): one row per name, nonce globally unique
across ALL signed terms, amounts recorded at first issuance so a re-sign reproduces identical values
under a fresh deadline. Terms-signing failure degrades to a claim without terms; the claim itself
never fails for a terms hiccup. The digest is pinned byte-for-byte against the contract strings in
`test/registrationTerms.test.ts`.

**Client** (`@obsidion/sdk`, `@obsidion/front-core`, web-wallet): `buildRegistrationIntent` /
`buildRegistrationSweepCall` take `signedTerms` (`EMPTY_SIGNED_TERMS` = immutable schedule); the
session assembles it from the claim response and caches it on the `NameClaimRecord` for the manual
sweep; the deposit floor prices off the signed amounts when held (`termsFor` seam in
`createRegistrationDepositReader`); the wallet persists the signed schedule beside the reservation
deadline and renders it in the deposit rows (waived = the terms' `reduced` flag; the signed fee is then the relayer's cut, shown as the network fee). The env/constant/chain quote
reconciliation only prices terms-less claims.

**oxide side**: the RegistrationController split (renamed from RegistrationTerms) lives on oxide
PR #511 (`feat/sipa-intents-l1`), behavior-identical to pre-split; the SignedTerms change is the
stacked oxide PR #530 (`feat/registration-signed-terms`) — forge 376 periphery tests, jest 13 + 75,
fmt/prettier clean. The wallet needs the #530 pin vendored before the signed-terms flow runs end to
end.

## 2. Wallet entry gated on waitlist admission

The campaign's `access_granted_at` (ULT-727) is the entry authority. The join key needs no new
state: the campaign's SIWE `walletAddress` IS the wallet's bootstrap EOA (identical PRF salt +
derivation label).

- **Campaign**: `POST /api/admission/verify` — body `{address, timestamp, signature}`, EIP-191 personal-sign over `OBSIDION_CAMPAIGN_AUTH_V1:ADMISSION:<lowercased address>:<unix seconds>` (±300 s), cookie-free and CORS-open. Answers the `/api/admission` shape; 404 for an address the campaign never saw. `Granted`'s "Launch app" hands off via the existing `walletHandoffUrl`.
- **Wallet**: entry = campaign-granted (checked with the bootstrap key, verdict cached in `webwallet.admission` — grants are add-only) OR a funded/confirmed registration (the paid queue-skip admits the moment the deposit is seen) OR no `VITE_CAMPAIGN_URL` configured (sandbox/self-host). `WalletGate` enforces it; onboarding completion (`finishSignup`), record-only entry, and `/enter` all run the same decision. Queued users keep the deposit panel with a line-position note — the deposit flow deliberately stays outside the wallet routes.

## 3. The wallet runs without a name

`WalletIdentity.handle` is optional. Entry writes an identity with just the address; Home shows a
standing "Pick your name" card; registering later asserts the EXISTING root passkey pinned to the
identity's address (never a second passkey). Tag surfaces degrade explicitly rather than pretend: no
SIPA deposit address (derived from the tag), no ClaimFPC sponsorship (needs a NameClaim), no XMTP
identity, no tag-embedded request-link sharing, until a name is registered. `/enter` with no
Registry record re-enters nameless when admission allows, instead of always bouncing to /claim.

A visitor with nothing on the device starts on a drawn tag instead: "Create wallet" asks the claim server for a random name (`POST /domain/draw`), the terms sheet holds it at the free price, and the signup enters at once or deposits first like any earned tag. Home offers a name of the user's own while the drawn tag's deposit is still owed; that claim reuses the passkey and replaces the unfunded record, since a funded tag is on the Registry and only a rename changes it.

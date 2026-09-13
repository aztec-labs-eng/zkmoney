---
title: The Secret Key (passkey-PRF–derived MSK)
---

# The Secret Key — how the Obsidion master key is derived from a passkey

The authoritative internal reference for **where the wallet's master secret key comes from**: it is
**derived from the signing passkey's WebAuthn PRF output**, not minted as a random scalar. This is
the secret-key half of the account model; the contract / signing / recovery machinery lives in
[`README.md`](./README.md).

> **Naming.** The code says **Obsidion**; the product ships as **zk.money**. Same thing.

**Audience:** internal engineers. Assumes the account-model basics in
[`README.md`](./README.md#the-secret-key-msk) (MSK → `deriveKeys` → address; the MSK _is_ your
identity and private state, the passkey only signs).

**Source of truth this summarizes:** the [`prf-compat`](https://github.com/obsidionlabs/prf-compat)
research harness (`prf-compat/docs/*`) and its second study,
[`prf-compat-v2`](https://github.com/obsidionlabs/prf-compat-v2), distilled here for wallet
engineers who don't need the full harness context.

---

## Table of Contents

- [TL;DR](#tldr)
- [Why derive the secret from PRF](#why-derive-the-secret-from-prf)
- [What WebAuthn PRF is](#what-webauthn-prf-is)
- [How the MSK is derived](#how-the-msk-is-derived)
- [The dual-salt problem (provider contextualization)](#the-dual-salt-problem-provider-contextualization)
- [Slot selection, fail-closed, and persistence](#slot-selection-fail-closed-and-persistence)
- [Determinism: what "same key everywhere" really means](#determinism-what-same-key-everywhere-really-means)
- [Known PRF issues](#known-prf-issues)
- [Supported passkey providers](#supported-passkey-providers)
- [Security keys (YubiKey)](#security-keys-yubikey)
- [Missing PRF and the orphan-passkey gotcha](#missing-prf-and-the-orphan-passkey-gotcha)
- [Recovery: verify-before-commit](#recovery-verify-before-commit)
- [Where the MSK lives at rest](#where-the-msk-lives-at-rest)
- [Open risks and caveats](#open-risks-and-caveats)
- [Code map](#code-map)
- [References](#references)

---

## TL;DR

- The **master secret key (MSK)** is `reduce_to_field( PRF_output )` — the WebAuthn PRF output of
  the account's passkey, evaluated under a **fixed salt**. It is **not** a random scalar.
- Because the address is a pure function of the MSK
  ([`README.md`](./README.md#key-and-address-derivation)), the **same passkey reproduces the same
  wallet** anywhere the credential is available, PRF round-trips, and the reader evaluates the salt
  slot that the creating route bound. The synced passkey provides the PRF output; there is no
  separate synced secret.
- PRF contextualization depends on the **provider and on the route** (iOS native, a browser reading
  its own local copy, or a browser asking another device over QR / hybrid). For iCloud Keychain
  every route agrees; for Google Password Manager and 1Password the local route and the cross-device
  route return **different values for the same passkey**. So every ceremony sends **two salts**, the
  mobile app binds the MSK to the slot chosen by the credential's **provider AAGUID**, and a reader
  on another route recovers by evaluating both slots and verifying the derived address. Unrecognized
  providers **fail closed** (wallet creation is refused) rather than risk an unrecoverable wallet.
- **Supported today, on mobile and on the web alike:** iCloud Keychain, Google Password Manager,
  1Password, recognized FIDO2 security keys (YubiKey; iOS 26.4+ on mobile, a laptop's own sheet on
  the web). **Refused when the provider surfaces an id we have not measured:** Proton Pass, LastPass,
  Bitwarden, Dashlane, NordPass, Samsung Pass, Windows Hello, … . The check runs on the id the
  provider reports, and an absent or all-zero id is admitted, because iCloud reports zeros on iOS
  and Chromium zeros every roaming key's — so where a browser withholds the id the provider check is
  steering rather than a gate, and the backup, PRF and route gates carry the weight.
- **At rest, the MSK is cached on the device that derived it:** in the iOS Keychain behind
  biometry, and on the web in the clear in the wallet origin's `localStorage`, proved against the
  stored account before it is used again (see [Where the MSK lives at rest](#where-the-msk-lives-at-rest)).

---

## Why derive the secret from PRF

A randomly generated MSK stored only in the device-local iOS Keychain would **limit the account to
that device**: the random secret would exist nowhere else, so a second device could not reconstruct
it without syncing the raw secret.

Deriving the MSK from the passkey's PRF avoids that device limit:

- The secret is **regenerable from the credential itself** — at login, after a reinstall, or on a
  new device, re-running the PRF on the same passkey reproduces the same MSK (and therefore the same
  address). No raw-secret sync needed.
- It **uses the passkey's existing sync.** A synced passkey (iCloud Keychain / GPM) is already
  available across the user's devices; deriving the MSK from it avoids a second synced secret.

The cost is that the wallet's identity now depends on a WebAuthn extension whose cross-device
behavior has limitations (route- and provider-dependent contextualization, an Apple sync bug, and
providers that return no PRF at all) — which is what the `prf-compat` harnesses were built to
measure, and what the rest of this doc covers.

---

## What WebAuthn PRF is

PRF (Pseudo-Random Function, the WebAuthn-L3 extension over CTAP2 `hmac-secret`) is a **keyed
function over a per-credential secret**:

```
PRF_output = HMAC-SHA256( CredRandom, contextualized(salt) )
```

- **`CredRandom`** is 32 bytes of random material the authenticator generates **once, at credential
  creation**, and **never lets leave** the authenticator. It is the "key" — per-credential and (per
  CTAP2 v2.1 §12.5) **constant for the life of the credential**.
- The function takes an arbitrary **salt** and returns a deterministic 32 bytes: **same credential +
  same salt → same output, every time.** That determinism is what makes it usable as a
  key-derivation root.
- One credential, one `CredRandom`, evaluated at as many salts as you like. A single ceremony can
  pass **two** salts (`eval.first`, `eval.second`) and get **both** outputs back from one user
  gesture, as required by the dual-salt design below.

> **Absence is not zeros.** An authenticator without PRF support does not fail the ceremony — it
> succeeds and the PRF result is simply **missing** (`clientExtensionResults.prf` absent). Detect by
> _presence_, never by "is it all-zeros." (`decodePrfOutput` returns `undefined` on absence.)

---

## How the MSK is derived

```
C   = SHA-256( utf8("obsidion.wallet.msk.prf.salt.v1") )   // the canonical 32-byte salt, frozen
MSK = Fr.fromBufferReduce( PRF(credential, C) )            // reduce 32 PRF bytes into the BN254 field
```

- The salt is **pre-hashed to exactly 32 bytes** (`MSK_PRF_SALT`). WebAuthn-L3 says PRF inputs
  SHOULD be 32 bytes, and implementations normalize shorter inputs differently (hash vs pad vs
  pass-through); pre-hashing removes that variance.
- **Never change the salt.** Every account's address derives from the MSK, so a different salt
  silently derives a _different_ wallet for the same passkey. A unit test pins `MSK_PRF_SALT` to
  `SHA-256(MSK_PRF_SALT_LABEL)`. If a new scheme is ever needed, add a `v2` salt alongside and keep
  `v1` for existing credentials.
- `fromBufferReduce` maps the 32 uniform PRF bytes into the field; the modulo bias is
  cryptographically negligible. The MSK path requires **exactly 32 bytes** — a shorter or malformed
  value is rejected rather than silently reduced.

The wallet defines the label, the salt bytes, and the accepted-provider AAGUIDs once, in
[`packages/core/src/constants/index.ts`](../../packages/core/src/constants/index.ts), with the salt
pinned by core's own test. The functions around them (`contextualize`, `pickPrfSlot`, the MSK
derivation) live in
[`packages/sdk/src/obsidion/alpha/auth/mskPrf.ts`](../../packages/sdk/src/obsidion/alpha/auth/mskPrf.ts),
and the mobile app keeps a byte-identical copy of that module at
[`packages/mobile/wallet-mobile/src/platform/passkey/mskPrf.ts`](../../packages/mobile/wallet-mobile/src/platform/passkey/mskPrf.ts)
because the mobile wrapper cannot share the SDK runtime module; both re-export the constants from
core and both are checked against the same parity fixture. The launch campaign web app, which
avoids the Aztec stack, runs its passkey ceremony and MSK derivation from
[`@obsidion/passkey-web`](../../packages/passkey-web/README.md) (whose `deriveMskFromPrf` is pinned
to the SDK's `Fr` derivation by the same fixture) and keeps a hex-pin test of its own as the drift
guard.

---

## The dual-salt problem (provider contextualization)

The subtlety that drives the whole design: **who applies the WebAuthn-L3 "contextualization" step**

```
K(x) = SHA-256( "WebAuthn PRF" ‖ 0x00 ‖ x )
```

before the authenticator HMACs the salt, and **how many times** it gets applied on the way from the
wallet to the credential's secret. That depends on two things: the **provider** holding the passkey,
and the **route** the request takes to it.

There are three routes:

- **iOS native** (`react-native-passkey` → `ASAuthorizationController`): the OS does not apply `K`;
  the provider may.
- **Local browser** (a browser reading the passkey its own device holds — Safari on the iPhone that
  made it, or a Mac reading its synced copy): the OS hands the salt to a third-party provider
  unchanged; Apple's own authenticator applies `K` once.
- **Cross-device** (a browser on one machine asking another device over QR / hybrid transport): the
  requesting browser applies `K` once before the salt leaves it; the answering device then behaves
  as in the local case.

Let `C` be the canonical salt and `A`, `H`, `G` the PRF as evaluated by iCloud Keychain, 1Password
and Google Password Manager. With `eval.first = C` and `eval.second = K(C)`, the wallet receives:

| Provider                | iOS native                         | Local browser                      | Cross-device (QR / hybrid)          |
| ----------------------- | ---------------------------------- | ---------------------------------- | ----------------------------------- |
| iCloud Keychain         | first `A(K(C))`, second `A(K²(C))` | first `A(K(C))`, second `A(K²(C))` | first `A(K(C))`, second `A(K²(C))`  |
| 1Password               | first `H(C)`, second `H(K(C))`     | first `H(C)`, second `H(K(C))`     | first `H(K(C))`, second `H(K²(C))`  |
| Google Password Manager | first `G(K(C))`, second `G(K²(C))` | first `G(K(C))`, second `G(K²(C))` | first `G(K²(C))`, second `G(K³(C))` |

Measured in `prf-compat` (2026-06) and `prf-compat-v2` (2026-08/09): the iOS-native column against
the local-browser column, the cross-device column from Chrome-initiated QR reads on the same
credentials, and the GPM cross-device cell confirmed live on iOS 26.5.2. Android-made GPM
credentials are unmeasured.

What the table says:

- **iCloud Keychain agrees on every route.** One value, `A(K(C))`, always in `first`.
- **For 1Password and GPM, the cross-device `first` equals the local `second`.** The local `first`
  appears nowhere in the cross-device column: a cross-device reader hashes whatever it sends, so
  reproducing it would need a SHA-256 preimage. A wallet bound to a third-party manager's local
  `first` can only ever be opened over the local route.
- **No single salt matches every provider on every route.** Sending both salts in one ceremony is
  what lets a reader on any route hold the value it needs; picking the right one is the slot
  decision below.

This is **one passkey, one `CredRandom`, evaluated at two inputs** — not two passkeys.

---

## Slot selection, fail-closed, and persistence

An **assertion carries no AAGUID** (the `AT` flag is only set on the _create_ response). So the slot
can only be decided **at create**, from the attestation's provider AAGUID, and then **persisted**
and reused at every later login/recovery.

```
slot = pickPrfSlot(aaguid):
  zeros / fbfc3007 (iCloud) / ∈ SECURITY_KEY_AAGUIDS / bada5566 (1Password)  → "first"
  ea9b8d66 (Google Password Manager)                                         → "second"
  anything else                                                              → THROW  (fail closed)
```

- **Fail closed is the safety property.** Binding the MSK to an unverified provider's slot risks a
  wallet no browser can ever reproduce — silent, unrecoverable fund loss. So `pickPrfSlot` throws on
  any AAGUID it hasn't empirically verified (including the unverified Apple-managed AAGUID), and the
  wallet refuses to create. Only iCloud (`first`), GPM (`second`), Apple's security-key path
  (`first`), and 1Password (`first`) are verified.
- **Why the AAGUID is trustworthy enough here:** on **iOS native** under `attestation: "none"`, only
  iCloud Keychain zeros its AAGUID — third-party providers (GPM, 1Password, …) surface their real
  one. (This is **iOS-native-only**: browser-side, Chrome and the native bridge pass iCloud's real
  AAGUID through, older Safari zeroed it, and current Safari is unmeasured — so the same inference
  does not hold on the web.) The AAGUID is self-reported, not cryptographically bound under `none`,
  so it is a provider _hint_, not a security control — fail-closed bounds a wrong/spoofed AAGUID to
  _refusal_, never a silent mis-bind.
- **Persistence.** The chosen slot, the AAGUID, and the account's L2 address are written to the
  iCloud-synced passkey-identity map (`PasskeyIdentityMapStore`), keyed by credentialId, so recovery
  on a fresh device can read them back.

The decision lives in `mskPrf.ts` (`pickPrfSlot`, over core's `SECURITY_KEY_AAGUIDS`); the dual-salt request and
AAGUID parsing live in
[`PasskeyAPIMobile.ts`](../../packages/mobile/wallet-mobile/src/platform/passkey/PasskeyAPIMobile.ts).

In route terms, the mobile pick binds an iCloud account to the value every route reproduces, a GPM
account to its **cross-device** value, and a 1Password account to its **local** value. A reader on a
different route therefore cannot assume the persisted slot: it evaluates both salts and lets the
derived address decide ([Recovery](#recovery-verify-before-commit)).

**The web wallet** (`packages/web-wallet`) follows the same model without an AAGUID: the browser
reports which authenticator class answered a ceremony, and that report picks the slot. A laptop asks
for a `cross-platform` authenticator (the phone, over QR / hybrid) and binds the account to `first`;
a phone browser asks for its own `platform` passkey and binds to `second`. Read across the table:
those are the two cells every other route reproduces in one of its slots (equal for 1Password and
Google Password Manager; for iCloud Keychain both values appear on every route). Every PRF-reading
ceremony sends both salts, and a read on any route evaluates both candidates and lets an anchor
decide (below). The device guess (user agent, Client Hints) only chooses which class to *request*. A
laptop refuses a local answer on every ceremony. A phone refuses another device's answer at creation,
so a phone user who picks "use another device" in the sheet gets a loud refusal rather than a wrong
slot; on a read, a phone accepts whichever route answered and lets the anchor decide.

What the browser can attest is the attachment, the backup-eligible flag and the transports the
authenticator supports, so what the wallet enforces on a laptop is "an authenticator that is not
this device, and either backed up or a security key". It cannot prove a phone answered. Laptop
requests carry no UI hint: both routes the policy accepts — a phone over QR, a security key over USB
— are offered by the browser's own sheet, and a hint opens it past whichever route it does not name.

A security key is told from a phone at creation by those transports: another device's answer listing
only physical transports (USB, NFC, Bluetooth, smart card) is a key, skips the backup gate because
it holds the only copy by design, must still return PRF, and binds `first`, the slot mobile binds,
so a wallet made on either side opens on the other. Anything less certain — a transport the wallet
does not know, an empty list, no list at all — counts as a phone and meets the gate. An assertion
carries no transports, so at sign-in a passkey from another device that cannot be backed up is
accepted when PRF works and the anchors below decide what, if anything, it opens; the device's own
answer is still refused. Creation refuses a passkey whose backup flag is unreadable, a provider
outside the measured set (naming it where the id is known), a provider that returns no PRF at all,
and a phone-local provider that evaluates only one salt.

Before any of that, a laptop is asked whether this browser can reach another device. A browser that
reports no route to a phone still starts the ceremony, because it can reach a security key over USB,
and the steps name the key instead of showing a QR code. Only a browser below the desktop floor
(Safari before 18, Firefox before 139) is refused outright. These rules, the gates, the
refusals and the WebAuthn wrapper live in
[`@obsidion/passkey-web`](../../packages/passkey-web/README.md) (`src/policy/`, `src/ceremony/`),
which the wallet composes: the wallet keeps its anchors, identity map and key cache and takes the
ceremony sequence and every decision in it from the package.

### Anchors on the web

A candidate is committed only when exactly one candidate is named by the first anchor tier that
answers. A browser that already holds the account has its own record (the local identity map:
credential → L2 address, slot), and that address is authoritative. A browser that has never held it
has one chain anchor: the L1 Registry record registration wrote for the OxideAccount the
candidate's bootstrap key predicts, which carries the account's L2 address. The account contract is
private and never publicly deployed, so nothing on L2 can be looked up. The L1 account's enrolled
passkey list (the r1 key registration installs, with the credential id as its metadata) names a
credential, not an L2 address, so it cannot anchor either. Two candidates named is an ambiguity error; none is "no wallet found"; a probe that cannot
answer aborts. In every non-answer nothing is committed and nothing is written. A nameless account
has no Registry record and therefore opens only on a browser that already holds its record.

A campaign hand-off (`/claim/:handle?entry=passkey`) arrives before the deposit has registered the
name, so the Registry has no record for either candidate. Its second anchor is the campaign's own
record of the signup: the campaign signed the user up under the bootstrap key it derived from the same
passkey, so the wallet asks the campaign's existing admission endpoint about each candidate's key
(signing with that key, as the admission gate already does), and the one the campaign has seen is the
account. A Registry record still wins, a campaign that cannot answer (or does not answer within the
verify's timeout) aborts the flow, and the tier only exists where a campaign is configured. What the
campaign receives is each candidate's bootstrap address with a possession signature, so it learns the
sibling's address; it never receives the credential id, the passkey's public key, a PRF output or an L2
address.

The campaign's own "Use your passkey" runs the same slot rule (`@obsidion/passkey-web`): it derives
a candidate per PRF slot and anchors the sign-in on its own admission record, signing in as the one
candidate it has seen and refusing a passkey it has never seen — a wallet-created passkey enters the
campaign only once the campaign holds a Registry anchor for it.

The hand-off names the passkey with `cred` and `pk` and, once the campaign follows the same slot rule,
adds `l2` (the L2 address it derived, `0x`-prefixed) and `pv=phone-v1` (the version of this slot rule).
When `pv` matches and `l2` names one candidate, that candidate is probed first and alone; a hint naming
neither, or a browser that already holds its own record for the passkey, leaves the set whole, and a
narrowed pass that anchors nothing is retried over both candidates. The hint orders and narrows; it
never anchors on its own.

"Find my passkey by tag" (`/enter`) is the same contract with a public hint. A sign-in prompt that
closed without a passkey, or a passkey no anchor names, offers the tag; the wallet reads the tag's
account on L1, takes the credential id from the metadata of its enrolled r1 key, and asks the browser
for that one credential (`allowCredentials`) with its on-chain public key as the `pk` hint. Anyone
can install any bytes as metadata on their own account, so the hint is checked like the hand-off's
(the key must be one the assertion's signature recovers to, and must match this browser's own
record when one exists) and then the usual anchors decide which account the passkey opens; the
tag's own L2 address only words the refusal. The lookup and the prompt each run under the user's
cancel, and the account commit is the point of no return: an entry reported after a late cancel
still completes.

### Real-device results

Pending. The release gate is the matrix below, run on real devices and recorded here with dates and
OS versions; mandatory cells block release, the Android cell becomes an unsupported combination the
wallet refuses if it fails.

| Provider · phone OS                 | Create on phone, open on Mac Chrome and Mac Safari over QR | Create on Mac over QR, open in the phone's browser | Mandatory |
| ----------------------------------- | ---------------------------------------------------------- | -------------------------------------------------- | --------- |
| iCloud Keychain · iOS 26.x          | —                                                          | —                                                  | yes       |
| 1Password · iOS 26.x                | —                                                          | —                                                  | yes       |
| Google Password Manager · Android   | —                                                          | —                                                  | no        |

Also to record: the prompt count on the laptop creation route (whether hybrid `create()` returns PRF
or the chained assertion runs), and that an iPhone in "request desktop site" mode and an Android
tablet are refused at creation.

---

## Determinism: what "same key everywhere" really means

PRF is deterministic — but "the same passkey gives the same MSK on every device" has **two
independent failure layers**.

**Layer 1 — contextualization (a design problem, handled by dual-salt).** The same passkey yields
different values on different routes for third-party providers (table above). Dual-salt plus a
persisted slot handle it on the creating device; a reader on another route handles it by evaluating
both slots and verifying the derived address before committing. A route that can never reproduce the
bound value (a third-party manager's local `first`, read cross-device) fails closed at that check.

**Layer 2 — divergent reads (an Apple bug, mitigated but not fixed).** For a _synced iCloud
Keychain_ credential, the spec says PRF must be byte-equal across devices (`CredRandom` is
per-credential, constant). In practice some OS versions produce a value for the "same" credential
that matches **neither** slot. Two classes are documented:

- **Reader-side, a synced copy on a Mac.** A Mac on **macOS 26.0–26.3** or **macOS 15.6.1–15.7.4**
  reading its synced copy of a credential minted on an iOS 26.x phone diverges intermittently
  (per-credential, not per-version: one tester recovering three credentials on a single 26.2.0 Mac
  had one diverge and the rest match). **macOS 26.4 and 15.7.5 are the fix lines**: no divergence
  observed on or above them. Every divergent read in the `prf-compat` samples matched neither slot,
  so verify-before-commit catches it.
- **Responder-side, a phone answering a QR.** An iPhone on **iOS 18.0–18.3** answering a hybrid
  request returned a different value than it returns locally
  ([Apple forum thread 764730](https://developer.apple.com/forums/thread/764730)); fixed in iOS 18.4
  / macOS 15.4 ([thread 774112](https://developer.apple.com/forums/thread/774112) covers the
  Safari-initiated side). This is why the iOS floor for the wallet is 18.4.

**Direction: iPhone-minted, Mac-read only.** `prf-compat-v2` ran the opposite direction —
credentials minted on a Mac and read on an iPhone — and saw no divergence; every divergent read in
both studies was an iOS-minted credential read on a Mac. Create side: in the `prf-compat` sample
every divergent read came from an iOS 26.x-minted credential (no iOS-18-minted credential diverged;
the lowest real iOS version in that sample was 18.6). A forum report of an iOS 18.6.2 phone
diverging on an iOS 26.5.2-minted passkey — and matching after upgrading — shows the reader-side
pattern is not Mac-only. 1Password and GPM have not been observed to diverge; their cross-route
differences are Layer 1, and their failures are no-PRF or no-sign-in (below). The samples are small
(~8 affected users, ~18 in-window recoveries), so treat the version boundaries as well-supported,
not exhaustively pinned.

The bug is real but **undocumented** by Apple (no release-note / CVE entry); two Apple engineers
confirmed on the forums that PRF "should be identical." It is silent, OS-version-dependent, and
per-credential — the lethal class for a key derived solely from PRF.

**Mitigations:**

1. **Route the read to the device that made the credential.** Hybrid transport (QR-to-phone) tunnels
   CTAP2 to the original authenticator, so no second device's local copy is involved. On its own
   this only removes the reader-side class: the responder-side class (iOS 18.0–18.3) still applies,
   and for third-party managers the cross-device route returns the Layer-1 value, not the local one.
   (Directional: hybrid can pull a credential _out of_ a phone, never out of a laptop.)
2. **Verify, don't assume** — see [Recovery](#recovery-verify-before-commit): the wallet re-derives
   candidate MSKs from both slots and checks the resulting address against a stored or on-chain
   anchor _before_ committing, so a diverged or wrong-route PRF fails loud instead of binding a
   wrong key. This is the mitigation that holds regardless of which class or version is involved.
3. **OS floors where the version is observable.** The mobile app enforces iOS 18.4. A macOS floor
   for a browser's local read is not enforceable: Safari 26 freezes the reported macOS version, so
   the web wallet cannot tell a bad-band Mac from a fixed one. The web policy removes the laptop's
   local read instead of flooring it.

> **Practically:** the mobile app derives and uses the MSK **on the creating device**, where it is
> deterministic, and recovers on a fresh phone through the verify-before-commit path. The web
> wallet never lets a laptop read its local copy, evaluates both salts on every read, and commits
> only a candidate an anchor names ([web policy](#slot-selection-fail-closed-and-persistence)).

---

## Known PRF issues

Three distinct failures have been measured or confirmed. They are different problems with different
symptoms; a reader that conflates them will apply the wrong fix.

| #   | Issue                                                | Where it shows                                                                                                                                                                                                                                                       | Symptom                                                                                                                                                                                                                                           | Fix / status                                                                                               | How the wallet handles it                                                                                                               |
| --- | ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **Reader-side divergence** (Apple `CredRandom` sync) | A Mac reading its synced iCloud copy of a credential minted on iOS 26.x, on macOS 26.0–26.3 or 15.6.1–15.7.4. iPhone-minted, Mac-read only: Mac-minted credentials read on iPhones never diverged (`prf-compat-v2`). One forum report of an iOS 18.6.2 phone reader. | PRF matches **neither** slot; intermittent per credential. Measured in `prf-compat` (7 of 7 affected users, ~88% of in-window recoveries).                                                                                                        | Apple, undocumented. Clean from macOS 26.4 and 15.7.5. Not observable in Safari 26 (frozen version token). | Verify-before-commit refuses the diverged value. The web policy stops laptops reading locally at all.                                   |
| 2   | **Responder-side divergence over hybrid**            | An iPhone on iOS 18.0–18.3 answering a QR / hybrid request.                                                                                                                                                                                                          | The phone returns a different value over hybrid than it returns locally. [Apple thread 764730](https://developer.apple.com/forums/thread/764730); the Safari-initiated side in [thread 774112](https://developer.apple.com/forums/thread/774112). | Fixed in iOS 18.4 / macOS 15.4.                                                                            | The mobile floor is iOS 18.4. Over hybrid the wallet cannot see the phone's version, so verify-before-commit is the backstop.           |
| 3   | **No PRF at all** (1Password desktop extension)      | 1Password's browser extension on macOS as the authenticator.                                                                                                                                                                                                         | The ceremony succeeds and `prf.results` is absent. Measured in `prf-compat`: 9 of 9 ceremonies, three testers. Not a wrong value — nothing to derive from.                                                                                        | Provider-side; unresolved as of the last measurement. The phone-side 1Password app returns PRF normally.   | Absence is a hard stop: refuse, leave the orphan credential, steer the user to another provider or route. Never treat absence as zeros. |

Not on this list because it is not a bug: the route-dependent contextualization of 1Password and GPM
(Layer 1). A report filed as FB22434584 (GPM on iOS 26.3.1 answering Windows Chrome over QR) is that
difference, not divergence.

---

## Supported passkey providers

The wallet creates a **platform** passkey; iOS routes the create to whichever credential manager the
user has defaulted, and `pickPrfSlot` decides whether that provider is usable. There is **no API to
force a specific provider** (it is a deliberate WebAuthn anti-discrimination stance) — the wallet
can only **steer + detect-and-fail-closed**.

| Provider                                                            | Status                           | Slot     | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------------------------------------------------- | -------------------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **iCloud Keychain**                                                 | ✅ Supported                     | `first`  | The default Apple path. Cross-device recovery of an iOS-26.x credential onto a macOS < 26.4 Mac is subject to the Apple sync bug (Layer 2).                                                                                                                                                                                                                                                                                                                                            |
| **Google Password Manager**                                         | ✅ Supported                     | `second` | iOS-native PRF works. Native `second` is the **cross-device** value (a laptop over QR reproduces it in its `first`); the phone's own browser returns it in `second`. **Desktop availability is doubly-gated** (the Google sync-passphrase + iOS→desktop propagation lag), so a GPM passkey is _not_ reliably usable on an arbitrary desktop; QR-to-phone is the robust path.                                                                                                           |
| **FIDO2 security keys (YubiKey 5)**                                 | ⚠️ Wired, pending hardware smoke | `first`  | Proven in `prf-compat` (YubiKey 5, iOS 26.4+). Create (via the single combined "Let's go" sheet) + sign + recover are wired end-to-end; not yet verified on a physical key — see [below](#security-keys-yubikey).                                                                                                                                                                                                                                                                      |
| **1Password**                                                       | ✅ Supported                     | `first`  | Native `first` is the **local** value (verified slot `first`, prf-compat live telemetry 2026-06-16); the phone's own browser reproduces it in `first`, a laptop over QR only in its `second`. Recover via the **native app**, the phone's browser, or 1Password's own cross-device sync. The desktop browser extension returned **no PRF** in every measured ceremony (9 of 9, three testers) — a hard stop, not a wrong value; R10 verify-before-commit is the backstop for the rest. |
| **Proton Pass / LastPass**                                          | ❌ Refused (fail-closed)         | —        | Reported not to produce a usable/reproducible PRF.                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| **Bitwarden, Dashlane, NordPass, Samsung Pass**                     | ❌ Refused (fail-closed)         | —        | Software managers; unverified slot → fail closed.                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| **Windows Hello, Chrome-profile, Apple-managed (MDM), any unknown** | ❌ Refused (fail-closed)         | —        | Unverified → fail closed.                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

> **Product consequence (open).** Fail-closed means a user whose **default** credential manager is
> one of the refused ones (e.g. a Bitwarden / Dashlane default) **cannot create a wallet** and today
> hits a raw error. Before real-user ship, onboarding needs copy that names the supported providers
> and steers the user to one (or to iCloud) — see [`README.md`](./README.md) follow-ups. This is a
> UX gap, not a safety gap (the fail-closed itself is correct).

---

## Security keys (YubiKey)

A PRF-capable FIDO2 security key is, functionally, a **hardware wallet**: a €15–55 tamper-resistant
device that derives the wallet secret, survives Apple-ID / iCloud loss (it is device-bound, not
synced), and is OS/browser-portable (one authenticator implementation → no provider
contextualization zoo; slot is always `first`).

What's true about the security-key path:

- **Verified:** `prf-compat` tester `loud-ember` round-tripped a **YubiKey 5 NFC** on **iOS 26.4+**,
  matching on the raw-canonical slot (`first`) — Apple's security-key path contextualizes
  internally, like iCloud.
- **iOS 26.4 is a hard floor.** Security-key PRF symbols exist only on iOS 26.4+; the
  `react-native-passkey` patch gates on `#available(iOS 26.4, *)`. Below the floor: create succeeds,
  PRF is null.
- **Two gestures at create.** CTAP2 `hmac-secret` (FIDO 2.1) only evaluates PRF on _assertion_ — at
  create it just provisions the secret. So a security-key signup is **create → immediate chained
  assertion** (touch + PIN twice), not one tap. (Only YubiKey fw 5.8's `hmac-secret-mc` returns PRF
  at create.) The wallet's create→chained-`sign` fallback already covers this and surfaces a hard,
  retryable error if the assertion fails.
- **UV must stay `required`.** `hmac-secret` keeps two secrets keyed on whether the assertion did
  user verification — same key + different UV ⇒ different PRF. Every ceremony pins
  `userVerification: "required"`; never relax it.
- **Slot from the detected credential CLASS, not the AAGUID.** The wallet creates with
  `attestation:"none"`, under which Apple may zero/anonymize the AAGUID (as iCloud's is on iOS
  native). The native delegate reports which `ASAuthorization*Credential` subclass it matched as
  `obsidionAuthenticatorClass` (`"platform"` | `"security-key"`); the JS reads that back
  **fail-closed** (an absent/unknown class **throws**, never defaults to platform) and fixes the
  security-key slot to `first` — never via `pickPrfSlot(aaguid)`. A class/AAGUID contradiction (a
  platform class carrying a YubiKey AAGUID, or a security-key class carrying a known platform
  AAGUID) **fails closed**. The `SECURITY_KEY_AAGUIDS` set is a best-effort **device-acceptance**
  gate (reject a recognized non-YubiKey-5 when a real AAGUID surfaces), not the fund-safety oracle.
- **The key IS the credential — single source of truth, by design.** No sync, no backup, no escrow.
  Lose the key, lose the funds — _intended_ (the deliberate hardware-wallet model; the counterpart
  to the platform path, where iCloud sync **is** the backup). A pre-ceremony expectation line on
  "Let's go" sets this up front, and a hard acknowledgement gate fires **after** the credential is
  detected as a security key and **before** the on-chain deploy (decline → only an orphan passkey,
  no committed wallet).

**Wallet status:** **wired end-to-end** — create + sign + recover, via a **single "Let's go"
button**. On iOS 26.4+ it presents a **combined** sheet (platform passkey **and** security key in
one iOS popup, via `Passkey.create`); below 26.4 it is platform-only. The wallet detects which
authenticator was used from the credential class and feeds the existing slot/persistence/recover
path. Sign uses `getSecurityKey` (surviving an app restart); recovery splits into **account-picker**
(forced dispatch + `allowCredentials` + mandatory R10 match) vs **fresh-discovery** (combined `get`,
type read back). A secondary "use a hardware security key" button is kept as an explicit forced
fallback. **Partly hardware-confirmed:** the combined-_create_ chooser **renders on iOS 26.5**
(on-device smoke 2026-06-16 — the create sheet shows platform providers + a Security-key/QR option
via "Save on Other Device"). Still **NOT verified** (needs a physical YubiKey): _completing_ a
security-key create + the chained PRF assertion. (Note: iOS's platform-create sheet also surfaces
that security-key option, so a security-key selection must route through the combined controller,
`mode:"combined"`, to be classed correctly — a security key selected during a forced-platform create
fails closed via the AAGUID gate.)

> **AAGUID note:** the empirically-proven YubiKey 5 NFC AAGUID
> (`d7781e5d-e353-46aa-afe2-3ca49f13332a`) is in `SECURITY_KEY_AAGUIDS` (the non-YubiKey-5 "Security
> Key by Yubico" was dropped); the set is the YubiKey 5 family used as a best-effort acceptance
> gate. The slot comes from the detected credential **class** (above), and under
> `attestation:"none"` only Apple's iCloud authenticator zeros its AAGUID — third-party providers
> and security keys surface the real one (prf-compat) — so the earlier "does `attestation:"none"`
> strip the security-key AAGUID?" precondition is **resolved (it doesn't)**. The honest residual
> caveats are the slot evidence (n=1 tester / one firmware) and the not-yet-completed security-key
> _create_ ceremony (the chooser renders on iOS 26.5; finishing a key-backed create needs a physical
> YubiKey). Other FIDO2 devices are a separate workstream.

---

## Missing PRF and the orphan-passkey gotcha

PRF support can only be known by **attempting creation** — so by the time you learn a provider lacks
(usable) PRF, the passkey **already exists** in the user's authenticator, and WebAuthn has **no
client-side delete**.

- **The wallet requires iOS 18.4 before creating a credential or prompting for a recovery
  assertion.** Below iOS 18, `create`/`get` still succeed but return no PRF. On iOS 18.0–18.3 PRF is
  present but can produce divergent output for the same passkey, which would derive the wrong MSK.
  `createNewWebauthnCredential` / `recoverWebauthnCredential` therefore fail before either action
  (`assertPlatformPrfSupported` in `src/platform/passkey/prfOsFloor.ts`, floor
  `MIN_IOS_MAJOR_FOR_PRF = 18`, `MIN_IOS_MINOR_FOR_PRF = 4`). An unknown or unparseable OS version
  is treated as supported; the later PRF-absent check is the fallback. Security keys use their own
  higher native floor, iOS 26.4.
- The wallet **also fails fast** if PRF is somehow absent on a supported OS: it reads the PRF result
  right after create, chains one assertion as a fallback (some authenticators only return PRF on
  assertion), and throws
  `Passkey did not return a PRF output — cannot regenerate the wallet master key (iOS 18+ required)`
  if the output is still missing (`MobileAlphaAuthService.ts:422-425`). This fallback message still
  says iOS 18+, but the enforced supported floor is iOS 18.4.
- A fail-closed `pickPrfSlot` throw, or a missing-PRF throw, leaves an **orphan passkey** for
  `auth.zk.money` in the user's manager. It is harmless, removable by the user (in their password
  manager, or with YubiKey Manager / a FIDO2 tool for a hardware key), and recoverable-from by
  simply retrying. The create-side error copy says so (see below). De-duping orphans on retry via
  `excludeCredentials` is a deferred follow-up — it would cross the sdk `createPasskey` interface,
  so it isn't mobile-only.

### Provider-failure steering (create-side error copy)

Every create-path failure throws a typed `PasskeyCreateError`
([`passkeyCreateError.ts`](../../packages/mobile/wallet-mobile/src/platform/passkey/passkeyCreateError.ts))
carrying a discriminant `kind`, the provider `aaguid` when one was parsed, and the orphan
`credentialId` — the last is **diagnostic only and never rendered or logged**.
`app/onboarding.tsx`'s create catch maps it to kind-specific copy via `providerSteering.messageFor`
(a pure, tested mapper); the wrapper `resolveCreateError` leaves every non-passkey error untouched
(a cancelled sheet stays silent; iOS floor errors requiring iOS 18.4 or 26.4, account-deploy errors,
and the tag-claim error pass through verbatim), so only passkey-provider failures are re-pointed at
the steering copy. This is deliberately **not** a blanket "any error → generic" mapper —
comprehensive typing at the throw sites (every passkey-internal failure is a `PasskeyCreateError`)
is what keeps raw provider strings from leaking, so the actionable non-passkey messages can be left
intact.

| `kind`                     | When                                                                                     | Steer                                                                                                                                                                                          |
| -------------------------- | ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `unsupported-provider`     | a platform passkey from a provider `pickPrfSlot` fails closed on                         | **Switch** — names the provider when the AAGUID resolves ("Bitwarden passkeys aren't supported yet"; generic otherwise) + the supported-options list + a password-manager orphan-removal line. |
| `unsupported-security-key` | a hardware key outside the YubiKey-5 acceptance set                                      | **Switch** — "only YubiKey 5 series" + the supported-options list + a "YubiKey Manager / FIDO2 tool" orphan line.                                                                              |
| `no-prf`                   | an **already-accepted** authenticator returned no PRF (even after the chained assertion) | **Retry** — the provider was accepted, so a retry reuses the slot; no provider-switch list, no orphan line.                                                                                    |
| `unexpected`               | an internal/parse/class-detection failure after the credential minted                    | **Retry** — safe generic copy; never the raw internal string.                                                                                                                                  |

The switch-to-supported list (iCloud Keychain / Google Password Manager / 1Password / a YubiKey 5
security key) is **derived from `mskPrf.ts`'s accepted constants** — a drift-guard test keeps it in
sync, so it can never list a provider `pickPrfSlot` rejects nor omit one it accepts. The AAGUID→name
map is best-effort (ported from `prf-compat`): an unrecognized AAGUID yields generic copy and is
logged device-local (never forwarded) so the map can be extended from real data; LastPass is not yet
in it.

---

## Recovery: verify-before-commit

Recovery re-derives the MSK from the passkey's PRF on a (possibly fresh) device. Because an
assertion has no AAGUID, and because Layer-2 divergence can yield a _wrong_ PRF, recovery does
**not** trust the re-derived value blindly:

1. `recoverPasskey` returns **both** slot candidates + the stored `expectedAddress` (read from the
   synced map by the **resolved** credentialId) — **without** reseeding the Keychain. It refuses a
   non-root credential (`isMskRoot:false`, a record whose PRF never derived the account MSK).
2. The orchestrator derives the **account address** for the preferred-slot candidate (via a pure,
   side-effect-free `deriveAccountAddress`), compares it to `expectedAddress`, and falls back to the
   other slot on mismatch.
3. Only a candidate whose derived address **matches** is committed (Keychain reseed). If neither
   matches — or no expected address is available — recovery **fails closed** rather than bind a
   wrong key. This is the "store a verifier, self-test before trusting" pattern that
   PRF-as-solo-root demands.

When the local device can't reproduce the PRF (no support there, or Layer-2 divergence), the
fallback is **QR → the user's phone** (hybrid), which asks the authenticator that holds
`CredRandom`. For a third-party manager that read returns the cross-device value (Layer 1), which is
why the caller evaluates both slots and lets the address decide rather than trusting the persisted
slot.

> Note: this section is about regenerating the _secret_ key from the passkey. Signing-key state on
> the account contract is append-only through `enable_key`, which an already-enabled key must sign
> (see [`README.md` › Entrypoints](./README.md#entrypoints)).

---

## Where the MSK lives at rest

The PRF output is the **source of truth**. The iOS Keychain caches the derived MSK on the device and
protects it with **biometry or the device passcode**:

- At login the wallet reads the cached MSK from the Keychain (one Face ID per process); the cache is
  process-lifetime and dropped only on explicit logout (`MobileAlphaAuthService`).
- On recovery / a cold Keychain, the MSK is re-derived from the passkey PRF and the Keychain cache
  is reseeded — this is what makes login work after a reinstall or on a new device.
- The Keychain entry uses `[.biometryAny, .or, .devicePasscode]` and `WhenUnlocked`
  (`react-native-keys` / `SecureKeys`); see
  [`README.md` › The secret key (MSK)](./README.md#the-secret-key-msk) for the storage attributes.

The web wallet caches the MSK **in the clear** in the wallet origin's `localStorage`
(`webwallet.msk`, beside the session pointers), an accepted risk: the laptop policy makes every
re-derivation a phone ceremony, and a refresh, a later tab, or a pasted payment link would otherwise
cost a QR scan each (the PXE's storage lock admits one tab at a time, so tabs open in turn). What
bounds it:

- `commitSecret` writes the cache only with the passkey the session was entered with; a commit
  without a passkey (the demo seed) caches nothing.
- Before a cached key is handed out, `WebAlphaAuthService` proves it: the cache names the session
  this tab is bound to, the credential has a breadcrumb with an address, the key re-derives the
  storage id, and, through a deriver and an account reader the wallet injects, the derived address
  equals both the breadcrumb's and the stored account's, whose passkey key and credential must also
  match the breadcrumb. A cache that fails a check is removed with the pointers and the service
  stays locked, so front-core never registers a key for a cross-wired blob; a check the wallet
  cannot run yet (the deriver or the account store threw) leaves the cache for the next read.
- Logout, the wizard's log-out, and a failed proof remove it. There is no browser-wide forget
  action, and no per-tab binding: `WebStorageAdapter` reads the active pointer on every operation,
  and nothing reloads a tab when the pointers move. What keeps a key out of another account's
  namespace is that the PXE's store admits one tab per origin, that a commit moves the pointers and
  the key together or fails, and that the entry screen replaces the document as soon as recovery
  lands on a different account. A tab-level binding with a pointer-change reload would be stronger;
  it is not implemented, and there is no verification case for it.
- Anyone with the browser profile reads it, and it also derives the L1 bootstrap key. There is no
  encryption and no biometric gate on the web (owner decision, 2026-09-04).

---

## Open risks and caveats

- **The web wallet's cached MSK is plain text in `localStorage`.** Anyone with the browser profile,
  a same-origin script, or a malicious extension reads the key and its L1 bootstrap key. Accepted
  by the owner over a passkey-wrapped or WebCrypto-wrapped cache. Logout is the mitigation that
  exists, and the restore proves the key against the stored account before use.
- **PRF is the solo root of recovery.** Lose every device/credential that can produce the canonical
  PRF → lose the wallet. There is no escrow today; verify-before-commit catches a _wrong_ PRF but
  not a _lost_ one. There is no on-chain recovery entrypoint
  ([`README.md` › Credential loss](./README.md#credential-loss)).
- **Layer-2 cross-device divergence is outside our control** — an Apple sync bug, mitigated (not
  fixed) by verify-before-commit, the iOS 18.4 floor, and routing reads to the creating device.
- **Layer-1 route dependence is handled on the web by binding the slot to the reported route** and
  anchoring every read; a nameless account, which has no Registry record, is the case with no anchor
  on a fresh browser and stays openable only where its record is.
- **Some providers return no PRF at all** (1Password's desktop browser extension, every measured
  ceremony). The wallet must treat absence as a hard stop and steer to another provider, never as a
  value to derive from.
- **Provider fail-closed is a UX cliff** for non-supported defaults (see the table callout) —
  softened (not removed) by the create-side provider-failure steering, which names the provider and
  steers to a supported option instead of surfacing a raw error.
- **The AAGUID is a self-reported hint** under `attestation: "none"` — adequate as a provider signal
  on iOS native, not a cryptographic control; `attestation: "direct"` (x5c chain) is the lever if it
  ever needs to be one.
- **Security-key slot evidence is n=1** (one `prf-compat` tester, one YubiKey 5 firmware), and the
  combined-_create_ chooser is unverified on-device — see the security-keys section. The proven
  YubiKey 5 NFC AAGUID is now in `SECURITY_KEY_AAGUIDS`, and the slot is fixed by the detected
  credential class regardless of the AAGUID.

---

## Code map

| Concern                                                                                        | File                                                                                                                                                                                                                                                                                                                  |
| ---------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Canonical salt, `K(x)` contextualize, AAGUID→slot `pickPrfSlot`, decode, MSK derivation        | Salt label and bytes, accepted-provider AAGUIDs, RP name: [`core/constants`](../../packages/core/src/constants/index.ts), the salt pinned by core's test. `K(x)` contextualize, AAGUID→slot `pickPrfSlot`, decode, MSK derivation: SDK [`mskPrf.ts`](../../packages/sdk/src/obsidion/alpha/auth/mskPrf.ts); byte-identical mobile copy [`mskPrf.ts`](../../packages/mobile/wallet-mobile/src/platform/passkey/mskPrf.ts), both checked against [`mskPrfParity.json`](../../packages/sdk/scripts/fixtures/mskPrfParity.json). The campaign re-exports the core constant from [`campaignKeys.ts`](../../packages/launch-campaign-web/src/registration/campaignKeys.ts) |
| `PrfSlot` shared type                                                                          | [`@obsidion/core` types](../../packages/core/src/types/index.ts)                                                                                                                                                                                                                                                      |
| Dual-salt request, AAGUID parse, slot pick at create, both-slot returns, security-key dispatch | [`PasskeyAPIMobile.ts`](../../packages/mobile/wallet-mobile/src/platform/passkey/PasskeyAPIMobile.ts)                                                                                                                                                                                                                 |
| Create/recover orchestration, commit-after-verify, MSK cache                                   | [`MobileAlphaAuthService.ts`](../../packages/mobile/wallet-mobile/src/platform/passkey/MobileAlphaAuthService.ts)                                                                                                                                                                                                     |
| Web policy: posture, route and slot rules, backup/PRF/provider gates, refusals and copy, ceremony drivers, WebAuthn wrapper, Aztec-free derivation | [`@obsidion/passkey-web`](../../packages/passkey-web/README.md): `src/policy/` and `src/ceremony/`, composed by the web wallet and the launch campaign; its `deriveMskFromPrf` is pinned to sdk's `deriveMskFromPrfOutput` by the `mskReductionVectors` in [`mskPrfParity.json`](../../packages/sdk/scripts/fixtures/mskPrfParity.json) |
| Web: anchors, plain-text MSK cache, proved restore, session binding                           | [`WebAlphaAuthService.ts`](../../packages/web-wallet/src/platform/auth/WebAlphaAuthService.ts), [`activeStorage.ts`](../../packages/web-wallet/src/platform/storage/activeStorage.ts)                        |
| Persisted slot/AAGUID/address (iCloud-synced)                                                  | [`PasskeyIdentityMapStore.ts`](../../packages/mobile/wallet-mobile/src/platform/passkey/PasskeyIdentityMapStore.ts)                                                                                                                                                                                                   |
| Typed create error + AAGUID→name + steering copy; onboarding catch decision                    | [`passkeyCreateError.ts`](../../packages/mobile/wallet-mobile/src/platform/passkey/passkeyCreateError.ts), [`providerSteering.ts`](../../packages/mobile/wallet-mobile/src/platform/passkey/providerSteering.ts), [`resolveCreateError.ts`](../../packages/mobile/wallet-mobile/src/onboarding/resolveCreateError.ts) |
| R10 verify-before-commit selection                                                             | [`selectRecoveredMsk.ts`](../../packages/front-core/src/core/services/selectRecoveredMsk.ts)                                                                                                                                                                                                                          |
| `AlphaAuthService` contract, pure `deriveAccountAddress`                                       | [`AlphaAuthService.ts`](../../packages/sdk/src/obsidion/alpha/auth/AlphaAuthService.ts), [`ObsidionWallet.ts`](../../packages/sdk/src/obsidion/ObsidionWallet.ts)                                                                                                                                                     |
| Security-key native PRF patch                                                                  | [`patches/react-native-passkey@3.4.0.patch`](../../packages/mobile/patches/)                                                                                                                                                                                                                                          |

---

## References

- **`prf-compat` harness**
  ([github.com/obsidionlabs/prf-compat](https://github.com/obsidionlabs/prf-compat)) — the source of
  every empirical claim here:
  - `docs/HOW_IT_WORKS.md` — the dual-salt design and the harness journey.
  - `docs/prf-cross-device-divergence.md` — the Apple `CredRandom` Tahoe-regression findings (Layer
    2).
  - `docs/passkey-provider-restriction.md` — why a provider can't be forced; the AAGUID taxonomy.
  - `docs/handling-missing-prf.md` — absence vs inconsistency; the orphan-passkey gotcha; solo-root
    rules.
  - `docs/fido2-security-key-devices.md` — YubiKey proof, the iOS 26.4 floor, the device catalog.
  - `docs/obsidion-wallet-prf-remediation.md` — the dual-salt + slot-pick remediation brief this
    implements.
- **`prf-compat-v2` study**
  ([github.com/obsidionlabs/prf-compat-v2](https://github.com/obsidionlabs/prf-compat-v2)) — the
  route × provider contextualization table, the macOS 15.x bad band, and the no-PRF class.
- **Apple Developer Forums:** [thread 764730](https://developer.apple.com/forums/thread/764730) (iOS
  18.0–18.3 hybrid responder divergence) and
  [thread 774112](https://developer.apple.com/forums/thread/774112) (Safari-initiated side, fixed
  macOS 15.4).
- **Account model:** [`README.md`](./README.md) (contract, signing key, cancel, security model).
- **Spec:** [WebAuthn L3 §10.1.4 (PRF)](https://www.w3.org/TR/webauthn-3/), CTAP2 v2.1 §12.5
  (`hmac-secret`).

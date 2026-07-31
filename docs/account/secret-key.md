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

> **Supersedes.** This doc describes the secret-key model introduced by **PR #386
> (`tm/new-onboarding-ux`)** and hardened by the dual-salt remediation. It **replaces** >
> [`README.md` › "The secret key (MSK)"](./README.md#the-secret-key-msk) (which still says the MSK
> is `Fr.random()`, device-local, with PRF as a "future direction") and the
> [`README.md` › "Future directions › Cross-device MSK sync via passkey PRF"](./README.md#future-directions)
> section. On this branch, PRF-derived MSK is **what ships**, not a future direction. Update the
> README when this merges.

**Source of truth this summarizes:** the [`prf-compat`](https://github.com/obsidionlabs/prf-compat)
research harness (`prf-compat/docs/*`), distilled here for wallet engineers who don't need the full
harness context.

---

## Table of Contents

- [TL;DR](#tldr)
- [Why derive the secret from PRF](#why-derive-the-secret-from-prf)
- [What WebAuthn PRF is](#what-webauthn-prf-is)
- [How the MSK is derived](#how-the-msk-is-derived)
- [The dual-salt problem (provider contextualization)](#the-dual-salt-problem-provider-contextualization)
- [Slot selection, fail-closed, and persistence](#slot-selection-fail-closed-and-persistence)
- [Determinism: what "same key everywhere" really means](#determinism-what-same-key-everywhere-really-means)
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
  wallet** — anywhere the credential is available and PRF round-trips. The secret rides the
  passkey's own iCloud sync; there is no separate synced secret.
- PRF contextualization is **provider-dependent** on iOS native, so every ceremony sends **two
  salts** and the wallet binds the MSK to the slot a browser would reproduce, chosen by the
  credential's **provider AAGUID**. Unrecognized providers **fail closed** (wallet creation is
  refused) rather than risk an unrecoverable wallet.
- **Supported today:** iCloud Keychain, Google Password Manager, 1Password, recognized FIDO2
  security keys (YubiKey, iOS 26.4+). **Refused (fail-closed):** everything else — Proton Pass,
  LastPass, Bitwarden, Dashlane, NordPass, Samsung Pass, Windows Hello, … .

---

## Why derive the secret from PRF

The earlier model (still described in the README) generated the MSK as `Fr.random()` and stored it
device-local in the iOS Keychain — which **pins the account to one device**: the random secret
exists nowhere else, so a second device has no way to reconstruct it without syncing the raw secret.

Deriving the MSK from the passkey's PRF removes that pin:

- The secret is **regenerable from the credential itself** — at login, after a reinstall, or on a
  new device, re-running the PRF on the same passkey reproduces the same MSK (and therefore the same
  address). No raw-secret sync needed.
- It **rides the passkey's existing sync.** A synced passkey (iCloud Keychain / GPM) already moves
  across the user's devices; deriving the MSK from it means the wallet inherits that reach instead
  of maintaining a second synced blob.

The cost is that the wallet's identity now depends on a WebAuthn extension whose cross-device
behavior has sharp edges (provider contextualization, an Apple sync bug) — which is exactly what the
`prf-compat` harness was built to measure, and what the rest of this doc covers.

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
  gesture — load-bearing for the dual-salt design below.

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

All of this lives in
[`packages/mobile/wallet-mobile/src/platform/passkey/mskPrf.ts`](../../packages/mobile/wallet-mobile/src/platform/passkey/mskPrf.ts).

---

## The dual-salt problem (provider contextualization)

The subtlety that drives the whole design: **who applies the WebAuthn-L3 "contextualization" step**

```
K(x) = SHA-256( "WebAuthn PRF" ‖ 0x00 ‖ x )
```

before the authenticator HMACs the salt.

- A **browser** _always_ applies `K` itself. So a future web/recovery surface that passes `C` as
  `eval.first` produces `X = HMAC(CredRandom, K(C))`. Call `X` the canonical, browser-reproducible
  value.
- **iOS native** (`react-native-passkey` → `ASAuthorizationController`) does **not** apply `K`.
  Whether `K` gets applied then depends on the **credential provider**:

| Provider (on iOS native)          | Does it contextualize internally? | iOS input that yields `X`                            |
| --------------------------------- | --------------------------------- | ---------------------------------------------------- |
| iCloud Keychain                   | **Yes**                           | `eval.first = C` (raw) → `HMAC(K(C)) = X`            |
| Google Password Manager           | **No**                            | `eval.second = K(C)` (pre-hashed) → `HMAC(K(C)) = X` |
| Apple security-key path (YubiKey) | **Yes**                           | `eval.first = C` (raw) → `HMAC(K(C)) = X`            |
| 1Password                         | **Yes**                           | `eval.first = C` (raw) → `HMAC(K(C)) = X`            |

So **no single iOS salt matches a browser for all providers.** The fix (proven empirically in
`prf-compat`, verified 2026-06-04/06-10) is **dual-salt**: send **both** `eval.first = C` and
`eval.second = K(C)` in one ceremony, get both outputs, and bind the MSK to the slot that equals `X`
— `first` for iCloud / security keys / 1Password, `second` for GPM. Exactly one of the two slots is
`X`; the other is a genuinely different value (a different salt is a different HMAC input).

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
  one. (This is **iOS-native-only**: on the _web_, Safari zeros _all_ platform authenticators, so
  the same inference does not hold browser-side.) The AAGUID is self-reported, not cryptographically
  bound under `none`, so it is a provider _hint_, not a security control — fail-closed bounds a
  wrong/spoofed AAGUID to _refusal_, never a silent mis-bind.
- **Persistence.** The chosen slot, the AAGUID, and the account's L2 address are written to the
  iCloud-synced passkey-identity map (`PasskeyIdentityMapStore`), keyed by credentialId, so recovery
  on a fresh device can read them back.

The decision lives in `mskPrf.ts` (`pickPrfSlot`, `SECURITY_KEY_AAGUIDS`); the dual-salt request and
AAGUID parsing live in
[`PasskeyAPIMobile.ts`](../../packages/mobile/wallet-mobile/src/platform/passkey/PasskeyAPIMobile.ts).

---

## Determinism: what "same key everywhere" really means

PRF is deterministic — but "the same passkey gives the same MSK on every device" has **two
independent failure layers**, and only one of them is solved by this codebase.

**Layer 1 — provider contextualization (solved here).** Different providers put `X` in different
slots. Dual-salt + the persisted slot absorb this completely: a given credential always derives the
MSK from the same slot.

**Layer 2 — Apple's cross-device `CredRandom` sync bug (NOT solved here; an Apple bug).** For a
_synced iCloud Keychain_ credential, the spec says PRF must be byte-equal across devices
(`CredRandom` is per-credential, constant). In practice Apple sometimes fails to sync `CredRandom`
consistently, so a second device's Secure Enclave produces its **own** PRF for the "same"
credential. `prf-compat` telemetry pins this to a **two-sided OS skew, not a bounded macOS
"bad-version" window**: divergence needs an iCloud credential **minted on iOS 26.x (Tahoe)** AND
recovered on **macOS below 26.4**. Both are necessary, and even with both met the outcome is a
**per-credential coin flip** — the sync bug is intermittent, not deterministic.

- **The create side matters** (absent from the earlier model). iCloud credentials minted on **iOS
  18.x never diverged** (0 of the iOS-18 cross-device recoveries sampled); every observed divergence
  came from an iOS-26.x credential.
- **macOS 26.4 is the fix line.** An iOS-26.x credential recovered on **macOS ≥ 26.4 reproduced
  every time** (0 divergences); below 26.4 it is unreliable. Lowest clean version observed: 26.4.1.
- **Not a version window.** The _same_ recovering macOS version lands on both sides — macOS 26.2.0
  and 15.6.1 each both matched and diverged across different credentials — so no version range
  deterministically fails; only the create+recover pairing, then chance. One tester recovering three
  credentials on a single 26.2.0 Mac had one diverge and the rest match.

Concrete incidence in the sample: for an iCloud passkey created on iOS 26.x and recovered on a
below-26.4 Mac, **every affected user (7 of 7) hit divergence on at least one credential** (~88% of
individual recoveries diverged). Divergence is **exclusively iCloud + cross-device (iPhone→Mac)** —
never same-device, never iPhone→iPhone; 1Password / GPM never diverge (they fail as no-PRF or
no-sign-in, a different problem). The sample is small (~8 affected users, ~18 in-window recoveries,
one clean-boundary version observed), so treat the boundaries as well-supported, not exhaustively
pinned.

The bug is real but **undocumented** by Apple (no 26.4 release-note / CVE entry); two Apple
engineers confirmed on the forums that PRF "should be identical." It is silent, OS-skew-dependent,
and per-credential — the lethal class for a key derived solely from PRF.

**Mitigations** (the `prf-compat` playbook):

1. **QR-to-phone (WebAuthn hybrid transport) is the robust recovery default.** Hybrid tunnels CTAP2
   to the _original_ authenticator (the phone), so the phone's `CredRandom` always answers — no
   second device's local copy, no divergence. (Directional: hybrid can pull a credential _out of_ a
   phone, never out of a laptop — so it rescues a phone-created credential, which is exactly what
   the wallet mints.)
2. **Pin an OS floor** (macOS 26.4+ / current iOS) for the local-recovery path.
3. **Verify, don't assume** — see [Recovery](#recovery-verify-before-commit): the wallet re-derives
   a candidate MSK and checks the resulting address against the stored one _before_ committing, so a
   diverged/wrong PRF fails loud instead of binding a wrong key.

> **Practically, today:** the wallet derives and uses the MSK **on the creating device**, where it
> is deterministic. Cross-device recovery (a future surface) is where Layer 2 bites, and where
> QR-to-phone + verify-before-commit are the answers.

---

## Supported passkey providers

The wallet creates a **platform** passkey; iOS routes the create to whichever credential manager the
user has defaulted, and `pickPrfSlot` decides whether that provider is usable. There is **no API to
force a specific provider** (it is a deliberate WebAuthn anti-discrimination stance) — the wallet
can only **steer + detect-and-fail-closed**.

| Provider                                                            | Status                           | Slot     | Notes                                                                                                                                                                                                                                                                                                                                          |
| ------------------------------------------------------------------- | -------------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **iCloud Keychain**                                                 | ✅ Supported                     | `first`  | The default Apple path. Cross-device recovery of an iOS-26.x credential onto a macOS < 26.4 Mac is subject to the Apple sync bug (Layer 2).                                                                                                                                                                                                    |
| **Google Password Manager**                                         | ✅ Supported                     | `second` | iOS-native PRF works. **Desktop availability is doubly-gated** (the Google sync-passphrase + iOS→desktop propagation lag) — so a GPM passkey is _not_ reliably usable on an arbitrary desktop; QR-to-phone is the robust path.                                                                                                                 |
| **FIDO2 security keys (YubiKey 5)**                                 | ⚠️ Wired, pending hardware smoke | `first`  | Proven in `prf-compat` (YubiKey 5, iOS 26.4+). Create (via the single combined "Let's go" sheet) + sign + recover are wired end-to-end; not yet verified on a physical key — see [below](#security-keys-yubikey).                                                                                                                              |
| **1Password**                                                       | ✅ Supported                     | `first`  | Contextualizes `K` internally on iOS native (like iCloud) → verified slot `first` (prf-compat live telemetry, 2026-06-16). Recover via the **native app** or 1Password's own cross-device sync — **not** a QR/hybrid surface (yields `second`) or the desktop browser extension (may return no PRF); R10 verify-before-commit is the backstop. |
| **Proton Pass / LastPass**                                          | ❌ Refused (fail-closed)         | —        | Reported not to produce a usable/reproducible PRF.                                                                                                                                                                                                                                                                                             |
| **Bitwarden, Dashlane, NordPass, Samsung Pass**                     | ❌ Refused (fail-closed)         | —        | Software managers; unverified slot → fail closed.                                                                                                                                                                                                                                                                                              |
| **Windows Hello, Chrome-profile, Apple-managed (MDM), any unknown** | ❌ Refused (fail-closed)         | —        | Unverified → fail closed.                                                                                                                                                                                                                                                                                                                      |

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
  no committed wallet). (Whether `recover_account` / signing-key rotation should be removed now the
  MSK Keychain item is device-local is an open question, deferred.)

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
that escape hatch, so a security-key selection must route through the combined controller,
`mode:"combined"`, to be classed correctly — a forced-platform create's escape-hatch security key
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

- **An iOS 18 floor gates a fresh create (before minting a credential) and recover (before prompting
  for an assertion).** Platform WebAuthn PRF first ships in iOS 18; below it, `create`/`get` still
  succeed but return no PRF — so `createNewWebauthnCredential` / `recoverWebauthnCredential` throw
  up front (`assertPlatformPrfSupported` in `src/platform/passkey/prfOsFloor.ts`, floor
  `MIN_IOS_MAJOR_FOR_PRF = 18`) rather than mint a passkey the wallet can never derive a key from.
  This is the primary defense against the orphan below. An unknown/unparseable OS version is treated
  as supported (the post-create PRF-absent check is the backstop); security keys are exempt (their
  own higher native floor, iOS 26.4); and signing-key **rotation** is exempt (it reuses the existing
  MSK and ignores the new credential's PRF, so it passes `requirePlatformPrf:false`).
- The wallet **also fails fast** if PRF is somehow absent on a supported OS: it reads the PRF result
  right after create, chains one assertion as a fallback (some authenticators only return PRF on
  assertion), and treats a still-missing output as fatal ("the wallet master key requires WebAuthn
  PRF — iOS 18+").
- A fail-closed `pickPrfSlot` throw, or a missing-PRF throw, leaves an **orphan passkey** for
  `obsidion.xyz` in the user's manager. It is harmless, removable by the user (in their password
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
(a cancelled sheet stays silent; the iOS-floor "iOS 18+/26.4+ required" message, account-deploy
errors, and the tag-claim error pass through verbatim), so only passkey-provider failures are
re-pointed at the steering copy. This is deliberately **not** a blanket "any error → generic" mapper
— comprehensive typing at the throw sites (every passkey-internal failure is a `PasskeyCreateError`)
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
   rotated, non-root credential (`isMskRoot:false`).
2. The orchestrator derives the **account address** for the preferred-slot candidate (via a pure,
   side-effect-free `deriveAccountAddress`), compares it to `expectedAddress`, and falls back to the
   other slot on mismatch.
3. Only a candidate whose derived address **matches** is committed (Keychain reseed). If neither
   matches — or no expected address is available — recovery **fails closed** rather than bind a
   wrong key. This is the "store a verifier, self-test before trusting" pattern that
   PRF-as-solo-root demands.

When the local device can't reproduce the PRF (no support there, or Layer-2 divergence), the robust
fallback is **QR → the user's phone** (hybrid), which re-derives the original, consistent PRF from
the authenticator that holds `CredRandom`.

> Note: this is distinct from the account contract's `recover_account` (enroll a _new signing key_
> by proving MSK knowledge — see [`README.md` › Recovery](./README.md#recovery)). That recovers the
> _signing_ key on-chain; this section is about regenerating the _secret_ key from the passkey.

---

## Where the MSK lives at rest

The PRF output is the **source of truth**; the iOS Keychain holds a **device-local, biometric-gated
cache** of the derived MSK:

- At login the wallet reads the cached MSK from the Keychain (one Face ID per process); the cache is
  process-lifetime and dropped only on explicit logout (`MobileAlphaAuthService`).
- On recovery / a cold Keychain, the MSK is re-derived from the passkey PRF and the Keychain cache
  is reseeded — this is what makes login work after a reinstall or on a new device.
- The Keychain entry is biometric-gated and `WhenUnlocked` (`react-native-keys` / `SecureKeys`); see
  [`README.md` › The secret key (MSK)](./README.md#the-secret-key-msk) for the storage attributes
  (note the README's "device-local, not PRF" framing predates this doc).

---

## Open risks and caveats

- **PRF is the solo root of recovery.** Lose every device/credential that can produce the canonical
  PRF → lose the wallet. There is no escrow today; verify-before-commit catches a _wrong_ PRF but
  not a _lost_ one. A recovery second factor (email/zkJWT) is planned
  ([`README.md`](./README.md#recovery-second-factor-todo)).
- **Layer-2 cross-device divergence is outside our control** — an Apple sync bug, mitigated (not
  fixed) by QR-to-phone + an OS floor + verify-before-commit.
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
| Canonical salt, `K(x)` contextualize, AAGUID→slot `pickPrfSlot`, decode, MSK derivation        | [`mskPrf.ts`](../../packages/mobile/wallet-mobile/src/platform/passkey/mskPrf.ts)                                                                                                                                                                                                                                     |
| `PrfSlot` shared type                                                                          | [`@obsidion/core` types](../../packages/core/src/types/index.ts)                                                                                                                                                                                                                                                      |
| Dual-salt request, AAGUID parse, slot pick at create, both-slot returns, security-key dispatch | [`PasskeyAPIMobile.ts`](../../packages/mobile/wallet-mobile/src/platform/passkey/PasskeyAPIMobile.ts)                                                                                                                                                                                                                 |
| Create/recover orchestration, commit-after-verify, MSK cache                                   | [`MobileAlphaAuthService.ts`](../../packages/mobile/wallet-mobile/src/platform/passkey/MobileAlphaAuthService.ts)                                                                                                                                                                                                     |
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
- **Account model:** [`README.md`](./README.md) (contract, signing key, recovery, security model).
- **Spec:** [WebAuthn L3 §10.1.4 (PRF)](https://www.w3.org/TR/webauthn-3/), CTAP2 v2.1 §12.5
  (`hmac-secret`).

---
title: The Secret Key (passkey-PRF–derived MSK)
---

# The Secret Key — how the Obsidion master key is derived from a passkey

This document explains **where the wallet's master secret key comes from**. It is
**derived from the signing passkey's WebAuthn PRF output**, not generated as a random scalar. The
contract, signing, and recovery implementation is described in
[`README.md`](./README.md).

> **Naming.** The code uses **Obsidion**, and the product name is **zk.money**. Both names refer to
> the same product.

**Audience:** internal engineers. Assumes the account-model basics in
[`README.md`](./README.md#the-secret-key-msk) (MSK → `deriveKeys` → address; the MSK _is_ your
identity and private state, the passkey only signs).

This document summarizes the relevant results from the
[`prf-compat`](https://github.com/obsidionlabs/prf-compat) research harness (`prf-compat/docs/*`).

---

## Table of Contents

- [TL;DR](#tldr)
- [PRF-based secret derivation](#prf-based-secret-derivation)
- [WebAuthn PRF](#webauthn-prf)
- [MSK derivation](#msk-derivation)
- [The dual-salt problem (provider contextualization)](#the-dual-salt-problem-provider-contextualization)
- [Slot selection, fail-closed, and persistence](#slot-selection-fail-closed-and-persistence)
- [Cross-device determinism](#cross-device-determinism)
- [Supported passkey providers](#supported-passkey-providers)
- [Security keys (YubiKey)](#security-keys-yubikey)
- [Missing PRF and leftover passkeys](#missing-prf-and-leftover-passkeys)
- [Recovery: verify-before-commit](#recovery-verify-before-commit)
- [MSK storage](#msk-storage)
- [Open risks and caveats](#open-risks-and-caveats)
- [Code map](#code-map)
- [References](#references)

---

## TL;DR

- The **master secret key (MSK)** is `reduce_to_field( PRF_output )` — the WebAuthn PRF output of
  the account's passkey, evaluated under a **fixed salt**. It is **not** a random scalar.
- Because the address is a pure function of the MSK
  ([`README.md`](./README.md#key-and-address-derivation)), the **same passkey reproduces the same
  wallet** anywhere the credential is available and PRF round-trips. The synced passkey provides
  the PRF output; there is no separate synced secret.
- PRF contextualization is **provider-dependent** on iOS native, so every ceremony sends **two
  salts** and the wallet binds the MSK to the slot a browser would reproduce, chosen by the
  credential's **provider AAGUID**. Unrecognized providers **fail closed** (wallet creation is
  refused) rather than risk an unrecoverable wallet.
- **Supported today:** iCloud Keychain, Google Password Manager, 1Password, recognized FIDO2
  security keys (YubiKey, iOS 26.4+). **Refused (fail-closed):** everything else — Proton Pass,
  LastPass, Bitwarden, Dashlane, NordPass, Samsung Pass, Windows Hello, … .

---

## PRF-based secret derivation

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
behavior has limitations (provider contextualization, an Apple sync bug) — which is what the
`prf-compat` harness was built to measure, and what the rest of this doc covers.

---

## WebAuthn PRF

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
- One credential has one `CredRandom`, which can be evaluated with multiple salts. A single ceremony can
  pass **two** salts (`eval.first`, `eval.second`) and get **both** outputs back from one user
  gesture, as required by the dual-salt design below.

> **Absence is not zeros.** An authenticator without PRF support does not fail the ceremony — it
> succeeds and the PRF result is **missing** (`clientExtensionResults.prf` absent). Detect by
> _presence_, never by "is it all-zeros." (`decodePrfOutput` returns `undefined` on absence.)

---

## MSK derivation

```
C   = SHA-256( utf8("obsidion.wallet.msk.prf.salt.v1") )   // the canonical 32-byte salt, frozen
MSK = Fr.fromBufferReduce( PRF(credential, C) )            // reduce 32 PRF bytes into the BN254 field
```

- The salt is **pre-hashed to exactly 32 bytes** (`MSK_PRF_SALT`). WebAuthn-L3 says PRF inputs
  SHOULD be 32 bytes, and implementations normalize shorter inputs differently (hash vs pad vs
  pass-through); pre-hashing removes that variance.
- **Never change the salt.** Every account's address derives from the MSK, so a different salt
  derives a _different_ wallet for the same passkey without reporting an error. A unit test pins `MSK_PRF_SALT` to
  `SHA-256(MSK_PRF_SALT_LABEL)`. If a new scheme is ever needed, add a `v2` salt alongside and keep
  `v1` for existing credentials.
- `fromBufferReduce` maps the 32 uniform PRF bytes into the field; the modulo bias is
  cryptographically negligible. The MSK path requires **exactly 32 bytes** — a shorter or malformed
  value is rejected without being reduced.

The canonical implementation is in
[`packages/sdk/src/obsidion/alpha/auth/mskPrf.ts`](../../packages/sdk/src/obsidion/alpha/auth/mskPrf.ts).
The mobile app keeps a byte-identical copy in a separate module at
[`packages/mobile/wallet-mobile/src/platform/passkey/mskPrf.ts`](../../packages/mobile/wallet-mobile/src/platform/passkey/mskPrf.ts)
because the mobile wrapper cannot share the SDK runtime module. Both copies are
checked against the same parity fixture.

---

## The dual-salt problem (provider contextualization)

The main implementation issue is **which component applies the WebAuthn-L3 "contextualization" step**

```
K(x) = SHA-256( "WebAuthn PRF" ‖ 0x00 ‖ x )
```

before the authenticator HMACs the salt.

- A **browser** _always_ applies `K` itself. A future web or recovery implementation that passes `C` as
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

An **assertion contains no AAGUID** (the `AT` flag is only set on the _create_ response). The slot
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
  any AAGUID it has not empirically verified (including the unverified Apple-managed AAGUID), and
  credential creation stops. Only iCloud (`first`), GPM (`second`), Apple's security-key path
  (`first`), and 1Password (`first`) are verified.
- **Use of the AAGUID:** on **iOS native** under `attestation: "none"`, only
  iCloud Keychain zeros its AAGUID. Third-party providers (GPM, 1Password, …) return their real
  one. (This is **iOS-native-only**: on the _web_, Safari zeros _all_ platform authenticators, so
  the same inference does not hold browser-side.) The AAGUID is self-reported, not cryptographically
  bound under `none`, so it is a provider hint rather than a security control. An unverified or
  spoofed AAGUID causes creation to be rejected instead of selecting an unverified slot.
- **Persistence.** The chosen slot, the AAGUID, and the account's L2 address are written to the
  iCloud-synced passkey-identity map (`PasskeyIdentityMapStore`), keyed by credentialId, so recovery
  on a fresh device can read them back.

`mskPrf.ts` implements the decision in `pickPrfSlot` and `SECURITY_KEY_AAGUIDS`. The dual-salt request and
AAGUID parsing are implemented in
[`PasskeyAPIMobile.ts`](../../packages/mobile/wallet-mobile/src/platform/passkey/PasskeyAPIMobile.ts).

---

## Cross-device determinism

PRF is deterministic, but two independent conditions can cause the same passkey to produce a
different MSK on another device. This code handles only the first condition.

**Layer 1 — provider contextualization (handled here).** Different providers put `X` in different
slots. The dual-salt request and persisted slot ensure that a credential derives the MSK from the
same slot.

**Layer 2 — Apple's cross-device `CredRandom` sync bug (not solved here; an Apple bug).** For a
_synced iCloud Keychain_ credential, the spec says PRF must be byte-equal across devices
(`CredRandom` is per-credential, constant). Apple sometimes fails to sync `CredRandom`
consistently, so a second device's Secure Enclave produces its **own** PRF for the "same"
credential. `prf-compat` telemetry pins this to a **two-sided OS skew, not a bounded macOS
"bad-version" window**: divergence needs an iCloud credential **created on iOS 26.x (Tahoe)** AND
recovered on **macOS below 26.4**. Both are necessary, and even when both apply the outcome is an
**unpredictable per-credential result**. The synchronization defect is intermittent rather than
deterministic.

- **Credential creation version.** iCloud credentials created on **iOS
  18.x never diverged** (0 of the iOS-18 cross-device recoveries sampled); every observed divergence
  came from an iOS-26.x credential.
- **macOS 26.4 is the first tested version without divergence.** An iOS-26.x credential recovered
  on **macOS ≥ 26.4 reproduced every time** (0 divergences); below 26.4 it is unreliable. Lowest
  version tested without divergence: 26.4.1.
- **Not a version window.** The _same_ recovering macOS version can produce matching or divergent
  output. macOS 26.2.0 and 15.6.1 each produced both results across different credentials, so no
  version range deterministically fails. The result depends on the create and recovery pairing and
  varies by credential. One tester recovering three credentials on a single 26.2.0 Mac had one
  diverge and the rest match.

Concrete incidence in the sample: for an iCloud passkey created on iOS 26.x and recovered on a
below-26.4 Mac, **every affected user (7 of 7) hit divergence on at least one credential** (~88% of
individual recoveries diverged). Divergence is **exclusively iCloud + cross-device (iPhone→Mac)** —
never same-device, never iPhone→iPhone; 1Password / GPM never diverge (they fail as no-PRF or
no-sign-in, a different problem). The sample is small (~8 affected users, ~18 in-window recoveries,
one version tested at the 26.4 boundary), so treat the boundaries as well-supported, not exhaustively
pinned.

The bug is real but **undocumented** by Apple (no 26.4 release-note / CVE entry); two Apple
engineers confirmed on the forums that PRF "should be identical." It is silent, OS-skew-dependent,
and per-credential. If PRF is the only recovery input, this can cause permanent loss.

**Mitigations** tested by `prf-compat`:

1. **QR-to-phone (WebAuthn hybrid transport) is the preferred recovery method.** Hybrid tunnels CTAP2
   to the _original_ authenticator (the phone), so the phone evaluates its own `CredRandom`. It does
   not use the second device's local copy. (Directional: hybrid can retrieve a credential from a
   phone, never from a laptop. This supports the phone-created credentials used by the wallet.)
2. **Pin an OS floor** (macOS 26.4+ / current iOS) for the local-recovery path.
3. **Verify, don't assume** — see [Recovery](#recovery-verify-before-commit): the wallet re-derives
   a candidate MSK and checks the resulting address against the stored one _before_ committing, so a
   diverged/wrong PRF fails loud instead of binding a wrong key.

> **Current behavior:** the wallet derives and uses the MSK **on the creating device**, where it
> is deterministic. Layer 2 can cause cross-device recovery to diverge. QR-to-phone and
> verify-before-commit mitigate that problem.

---

## Supported passkey providers

The wallet creates a **platform** passkey; iOS routes the create to whichever credential manager the
user has defaulted, and `pickPrfSlot` decides whether that provider is usable. There is **no API to
force a specific provider** because WebAuthn prevents provider discrimination. The wallet can only
show provider guidance and reject providers whose PRF behavior is not verified.

| Provider                                                            | Status                           | Slot     | Notes                                                                                                                                                                                                                                                                                                                                          |
| ------------------------------------------------------------------- | -------------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **iCloud Keychain**                                                 | Supported                       | `first`  | The default Apple path. Cross-device recovery of an iOS-26.x credential onto a macOS < 26.4 Mac is subject to the Apple sync bug (Layer 2).                                                                                                                                                                                                    |
| **Google Password Manager**                                         | Supported                       | `second` | iOS-native PRF works. **Desktop availability depends on two conditions**: the Google synchronization passphrase and the iOS-to-desktop propagation delay. A GPM passkey is not reliably available on every desktop; QR-to-phone uses the original authenticator.                                                                              |
| **FIDO2 security keys (YubiKey 5)**                                 | Implemented; hardware test pending | `first`  | `prf-compat` verified PRF on a YubiKey 5 with iOS 26.4+. Create, sign, and recovery are implemented but have not been verified with a physical key. See [below](#security-keys-yubikey).                                                                                                                                                    |
| **1Password**                                                       | Supported                       | `first`  | Contextualizes `K` internally on iOS native, like iCloud, and uses verified slot `first` (`prf-compat` telemetry, 2026-06-16). Recover through the **native app** or 1Password synchronization. QR/hybrid yields `second`, and the desktop browser extension may return no PRF. R10 verify-before-commit performs the final check.             |
| **Proton Pass / LastPass**                                          | Rejected (fail closed)           | —        | Reported not to produce a usable or reproducible PRF.                                                                                                                                                                                                                                                                                         |
| **Bitwarden, Dashlane, NordPass, Samsung Pass**                     | Rejected (fail closed)           | —        | Software managers; unverified slot → fail closed.                                                                                                                                                                                                                                                                                              |
| **Windows Hello, Chrome-profile, Apple-managed (MDM), any unknown** | Rejected (fail closed)           | —        | Unverified → fail closed.                                                                                                                                                                                                                                                                                                                      |

> **Product consequence (open).** Fail-closed means a user whose **default** credential manager is
> one of the refused ones (e.g. a Bitwarden / Dashlane default) **cannot create a wallet**. Before a
> public release, onboarding must name the supported providers and direct the user to one of them.
> See [`README.md`](./README.md) follow-ups. This is a usability limitation; rejecting an unverified
> provider is the required security behavior.

---

## Security keys (YubiKey)

A PRF-capable FIDO2 security key is, functionally, a **hardware wallet**: a €15–55 tamper-resistant
device that derives the wallet secret, survives Apple-ID / iCloud loss (it is device-bound, not
synced), and works across supported operating systems and browsers. One authenticator
implementation removes provider-specific contextualization differences; the slot is always `first`.

The security-key implementation has these properties:

- **Verified:** `prf-compat` tester `loud-ember` round-tripped a **YubiKey 5 NFC** on **iOS 26.4+**,
  matching on the raw-canonical slot (`first`) — Apple's security-key path contextualizes
  internally, like iCloud.
- **iOS 26.4 is the minimum supported version.** Security-key PRF symbols exist only on iOS 26.4+; the
  `react-native-passkey` patch uses `#available(iOS 26.4, *)`. On earlier versions, create succeeds but
  PRF is null.
- **Two gestures at create.** CTAP2 `hmac-secret` (FIDO 2.1) only evaluates PRF on _assertion_ — at
  create it only provisions the secret. A security-key signup therefore requires **create → immediate chained
  assertion** (touch + PIN twice), not one tap. (Only YubiKey fw 5.8's `hmac-secret-mc` returns PRF
  at create.) The wallet's create→chained-`sign` fallback handles this and returns a retryable error
  if the assertion fails.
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
  AAGUID) **fails closed**. The `SECURITY_KEY_AAGUIDS` set is a best-effort device-acceptance
  filter. It rejects a recognized non-YubiKey-5 when a real AAGUID is present, but it is not
  sufficient by itself to protect the funds.
- **The hardware key is the only copy of the credential.** There is no synchronization, backup, or escrow.
  If the key is lost, the funds cannot be recovered. This is the intended hardware-wallet model; in
  the platform path, iCloud synchronization provides the backup. The UI explains this before
  creation and requires acknowledgment after detecting a security key but before the on-chain
  deployment. Declining leaves a passkey but does not create a wallet. Whether `recover_account` or
  signing-key rotation should be removed now that the MSK Keychain item is device-local remains an
  open question.

**Wallet status:** create, sign, and recovery are implemented through a **single "Let's go"
button**. On iOS 26.4+ it presents a **combined** sheet (platform passkey **and** security key in
one iOS popup, via `Passkey.create`); below 26.4 it is platform-only. The wallet detects which
authenticator was used from the credential class and passes the result to the existing slot, persistence, and recovery
path. Sign uses `getSecurityKey` (surviving an app restart); recovery splits into **account-picker**
(forced dispatch + `allowCredentials` + mandatory R10 match) vs **fresh-discovery** (combined `get`,
type read back). A secondary "use a hardware security key" button is kept as an explicit forced
fallback. **Hardware test status:** the combined-_create_ chooser **renders on iOS 26.5**
(on-device smoke 2026-06-16 — the create sheet shows platform providers + a Security-key/QR option
via "Save on Other Device"). Still **not verified** (needs a physical YubiKey): _completing_ a
security-key create + the chained PRF assertion. (Note: iOS's platform-create sheet also displays
that security-key option, so a security-key selection must route through the combined controller,
`mode:"combined"`, to be classed correctly — a security key selected during a forced-platform create
  fails closed via the AAGUID check.)

> **AAGUID note:** the empirically-proven YubiKey 5 NFC AAGUID
> (`d7781e5d-e353-46aa-afe2-3ca49f13332a`) is in `SECURITY_KEY_AAGUIDS` (the non-YubiKey-5 "Security
> Key by Yubico" was dropped); the set is the YubiKey 5 family used as a best-effort acceptance
> check. The slot comes from the detected credential **class** (above), and under
> `attestation:"none"` only Apple's iCloud authenticator zeros its AAGUID — third-party providers
> and security keys return the real one (`prf-compat`) — so the earlier "does `attestation:"none"`
> strip the security-key AAGUID?" precondition is **resolved (it does not)**. The remaining
> limitations are the slot evidence (one tester and one firmware version) and the incomplete security-key
> _create_ ceremony (the chooser renders on iOS 26.5; finishing a key-backed create needs a physical
> YubiKey). Other FIDO2 devices are a separate workstream.

---

## Missing PRF and leftover passkeys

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
  higher native floor, iOS 26.4. Signing-key **rotation** also skips this check because it reuses the
  existing MSK and ignores the new credential's PRF (`requirePlatformPrf:false`).
- The wallet **also fails fast** if PRF is somehow absent on a supported OS: it reads the PRF result
  right after create, chains one assertion as a fallback (some authenticators only return PRF on
  assertion), and throws `Passkey did not return a PRF output — cannot regenerate the wallet master
  key (iOS 18+ required)` if the output is still missing (`MobileAlphaAuthService.ts:422-425`). This
  fallback message still says iOS 18+, but the enforced supported floor is iOS 18.4.
- A fail-closed `pickPrfSlot` throw, or a missing-PRF throw, leaves a **passkey without a wallet account** for
  `auth.zk.money` in the user's manager. It is harmless, removable by the user (in their password
  manager, or with YubiKey Manager / a FIDO2 tool for a hardware key), and the wallet can use it when
  the user retries. The create-side error copy says so (see below). Preventing duplicate leftover passkeys via
  `excludeCredentials` is a deferred follow-up — it would cross the sdk `createPasskey` interface,
  so it isn't mobile-only.

### Provider-specific create errors

Every create-path failure throws a typed `PasskeyCreateError`
([`passkeyCreateError.ts`](../../packages/mobile/wallet-mobile/src/platform/passkey/passkeyCreateError.ts))
carrying a discriminant `kind`, the provider `aaguid` when one was parsed, and the leftover
`credentialId` — the last is **diagnostic only and never rendered or logged**.
`app/onboarding.tsx`'s create catch maps it to kind-specific copy via `providerSteering.messageFor`
(a pure, tested mapper); the wrapper `resolveCreateError` leaves every non-passkey error untouched
(a cancelled sheet stays silent; iOS floor errors requiring iOS 18.4 or 26.4, account-deploy
errors, and the tag-claim error pass through unchanged), so only passkey-provider failures are
replaced with provider guidance. This is not a general "any error → generic" mapper. Every
passkey-internal failure is typed as a `PasskeyCreateError`, which prevents raw provider strings
from being displayed while leaving other error messages unchanged.

| `kind`                     | When                                                                                     | Response                                                                                                                                                                                       |
| -------------------------- | ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `unsupported-provider`     | a platform passkey from a provider `pickPrfSlot` fails closed on                         | **Switch** — names the provider when the AAGUID resolves ("Bitwarden passkeys aren't supported yet"; generic otherwise) + the supported-options list + instructions for removing the leftover passkey from a password manager. |
| `unsupported-security-key` | a hardware key outside the YubiKey-5 acceptance set                                      | **Switch** — "only YubiKey 5 series" + the supported-options list + instructions for removing the leftover key with YubiKey Manager or a FIDO2 tool.                                                                              |
| `no-prf`                   | an **already-accepted** authenticator returned no PRF (even after the chained assertion) | **Retry** — the provider was accepted, so a retry reuses the slot; no provider-switch list or leftover-passkey instructions.                                                                                    |
| `unexpected`               | an internal/parse/class-detection failure after credential creation                      | **Retry** — safe generic copy; never the raw internal string.                                                                                                                                  |

The switch-to-supported list (iCloud Keychain / Google Password Manager / 1Password / a YubiKey 5
security key) is **derived from `mskPrf.ts`'s accepted constants**. A test keeps the list synchronized,
so it cannot list a provider `pickPrfSlot` rejects or omit one it accepts. The AAGUID→name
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
   wrong key. This validates the recovered key before storing it, which is required because PRF is
   the only current recovery input.

When the local device cannot reproduce the PRF because of missing support or Layer-2 divergence,
the fallback is **QR → the user's phone** (hybrid). It derives the original PRF from the
authenticator that holds `CredRandom`.

> Note: this is distinct from the account contract's `recover_account` (enroll a _new signing key_
> by proving MSK knowledge — see [`README.md` › Recovery](./README.md#recovery)). That recovers the
> _signing_ key on-chain; this section is about regenerating the _secret_ key from the passkey.

---

## MSK storage

The PRF output determines the MSK. The iOS Keychain caches the derived MSK on the device and
protects it with **biometry or the device passcode**:

- At login the wallet reads the cached MSK from the Keychain (one Face ID per process). The cache
  lasts for the process and is deleted only on explicit logout (`MobileAlphaAuthService`).
- On recovery or when the Keychain entry is missing, the MSK is re-derived from the passkey PRF and
  written to the Keychain again. This allows login after a reinstall or on a new device.
- The Keychain entry uses `[.biometryAny, .or, .devicePasscode]` and `WhenUnlocked`
  (`react-native-keys` / `SecureKeys`); see
  [`README.md` › The secret key (MSK)](./README.md#the-secret-key-msk) for the storage attributes.

---

## Open risks and caveats

- **PRF is the only current recovery input.** Losing every device or credential that can produce the
  canonical PRF makes the wallet unrecoverable. There is no escrow. Verify-before-commit detects an
  incorrect PRF but cannot recover a lost one. A recovery second factor (email/zkJWT) is planned
  ([`README.md`](./README.md#recovery-second-factor-todo)).
- **Layer-2 cross-device divergence is outside our control** — an Apple sync bug, mitigated (not
  fixed) by QR-to-phone + an OS floor + verify-before-commit.
- **Fail-closed provider checks prevent wallet creation with unsupported default providers.** The
  create error names the provider when possible and lists supported options instead of displaying
  the raw error.
- **The AAGUID is a self-reported hint** under `attestation: "none"` — adequate as a provider signal
  on iOS native, not a cryptographic control. `attestation: "direct"` with an x5c chain would
  cryptographically bind the AAGUID if required.
- **Security-key slot evidence is n=1** (one `prf-compat` tester, one YubiKey 5 firmware), and the
  combined-_create_ chooser is unverified on-device — see the security-keys section. The proven
  YubiKey 5 NFC AAGUID is now in `SECURITY_KEY_AAGUIDS`, and the slot is fixed by the detected
  credential class regardless of the AAGUID.

---

## Code map

| Concern                                                                                        | File                                                                                                                                                                                                                                                                                                                  |
| ---------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Canonical salt, `K(x)` contextualize, AAGUID→slot `pickPrfSlot`, decode, MSK derivation        | Canonical SDK [`mskPrf.ts`](../../packages/sdk/src/obsidion/alpha/auth/mskPrf.ts); byte-identical mobile copy [`mskPrf.ts`](../../packages/mobile/wallet-mobile/src/platform/passkey/mskPrf.ts), both checked against [`mskPrfParity.json`](../../packages/sdk/scripts/fixtures/mskPrfParity.json)                                                                                          |
| `PrfSlot` shared type                                                                          | [`@obsidion/core` types](../../packages/core/src/types/index.ts)                                                                                                                                                                                                                                                      |
| Dual-salt request, AAGUID parse, slot pick at create, both-slot returns, security-key dispatch | [`PasskeyAPIMobile.ts`](../../packages/mobile/wallet-mobile/src/platform/passkey/PasskeyAPIMobile.ts)                                                                                                                                                                                                                 |
| Create/recover process, commit-after-verify, MSK cache                                         | [`MobileAlphaAuthService.ts`](../../packages/mobile/wallet-mobile/src/platform/passkey/MobileAlphaAuthService.ts)                                                                                                                                                                                                     |
| Persisted slot/AAGUID/address (iCloud-synced)                                                  | [`PasskeyIdentityMapStore.ts`](../../packages/mobile/wallet-mobile/src/platform/passkey/PasskeyIdentityMapStore.ts)                                                                                                                                                                                                   |
| Typed create error + AAGUID→name + provider guidance; onboarding catch decision                | [`passkeyCreateError.ts`](../../packages/mobile/wallet-mobile/src/platform/passkey/passkeyCreateError.ts), [`providerSteering.ts`](../../packages/mobile/wallet-mobile/src/platform/passkey/providerSteering.ts), [`resolveCreateError.ts`](../../packages/mobile/wallet-mobile/src/onboarding/resolveCreateError.ts) |
| R10 verify-before-commit selection                                                             | [`selectRecoveredMsk.ts`](../../packages/front-core/src/core/services/selectRecoveredMsk.ts)                                                                                                                                                                                                                          |
| `AlphaAuthService` contract, pure `deriveAccountAddress`                                       | [`AlphaAuthService.ts`](../../packages/sdk/src/obsidion/alpha/auth/AlphaAuthService.ts), [`ObsidionWallet.ts`](../../packages/sdk/src/obsidion/ObsidionWallet.ts)                                                                                                                                                     |
| Security-key native PRF patch                                                                  | [`patches/react-native-passkey@3.4.0.patch`](../../packages/mobile/patches/)                                                                                                                                                                                                                                          |

---

## References

- **`prf-compat` harness**
  ([github.com/obsidionlabs/prf-compat](https://github.com/obsidionlabs/prf-compat)) — the source of
  every empirical claim here:
  - `docs/HOW_IT_WORKS.md` — the dual-salt design and test-harness behavior.
  - `docs/prf-cross-device-divergence.md` — the Apple `CredRandom` Tahoe-regression findings (Layer
    2).
  - `docs/passkey-provider-restriction.md` — why a provider can't be forced; the AAGUID taxonomy.
  - `docs/handling-missing-prf.md` — absence vs inconsistency, leftover passkeys, and single-root
    rules.
  - `docs/fido2-security-key-devices.md` — YubiKey proof, the iOS 26.4 floor, the device catalog.
  - `docs/obsidion-wallet-prf-remediation.md` — the dual-salt + slot-pick remediation brief this
    implements.
- **Account model:** [`README.md`](./README.md) (contract, signing key, recovery, security model).
- **Spec:** [WebAuthn L3 §10.1.4 (PRF)](https://www.w3.org/TR/webauthn-3/), CTAP2 v2.1 §12.5
  (`hmac-secret`).

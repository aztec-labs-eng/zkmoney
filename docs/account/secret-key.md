---
title: The Secret Key (passkey-PRF–derived MSK)
---

# The Secret Key — how the Obsidion master key is derived from a passkey

The authoritative internal reference for **where the wallet's master secret key comes from**: it is
**derived from the signing passkey's WebAuthn PRF output**, not minted as a random scalar. This is
the secret-key half of the account model; the contract / signing / recovery machinery lives in
[`README.md`](./README.md).

> **Naming.** The code says **Obsidion**; the product ships as **zk.money**. Same thing.

**Audience:** internal engineers working on the web wallet. Assumes the account-model basics in
[`README.md`](./README.md#the-secret-key-msk) (MSK → account secret key → `deriveKeys`, plus the
passkey's committed public key → address; the MSK _is_ your private state, the passkey signs and is
part of the address).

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
- [Backup passkeys](#backup-passkeys)
- [Missing PRF and the orphan-passkey gotcha](#missing-prf-and-the-orphan-passkey-gotcha)
- [Recovery: verify-before-commit](#recovery-verify-before-commit)
- [Where the MSK lives at rest](#where-the-msk-lives-at-rest)
- [Backup passkey envelope](#backup-passkey-envelope)
- [Open risks and caveats](#open-risks-and-caveats)
- [Code map](#code-map)
- [References](#references)

---

## TL;DR

- The **master secret key (MSK)** is `reduce_to_field( PRF_output )` — the WebAuthn PRF output of
  the account's passkey, evaluated under a **fixed salt**. It is **not** a random scalar.
- Because the address is a pure function of the MSK and the passkey's public key
  ([`README.md`](./README.md#key-and-address-derivation)), the **same passkey reproduces the same
  wallet** anywhere the credential is available, PRF round-trips, and the reader holds the value the
  creating route bound. The synced passkey provides both the PRF output and the signing key; there
  is no separate synced secret.
- What the passkey is asked to evaluate depends on the **provider and on the route**. The web wallet
  has two routes: the phone's own browser reading its own passkey (`platform`), and a laptop browser
  asking another device — a phone over QR / hybrid, or a security key (`cross-platform`). For iCloud
  Keychain and security keys the two routes agree; for Google Password Manager and 1Password they
  return **different values for the same passkey**. So every ceremony sends **two salts**, the slot
  the account binds to is chosen by the **route the browser reports** (`platform` → `second`,
  `cross-platform` → `first`), and every later read evaluates both slots and lets an **anchor** (the
  local record, the L1 Registry, account-service's claim ledger) decide which candidate is the
  account. At **sign-in** a laptop admits whichever device the browser's own prompt offers — this
  computer's synced copy, a phone over QR, a security key, or Proton Pass's extension on Chromium —
  and the anchors decide as always. At **creation** a laptop binds from its own password manager
  only where that manager was measured to read its own copy right — Apple Passwords on a Mac in
  Chromium reporting macOS 15 or later, Safari 26.4 or later and Firefox 153 or later, Google
  Password Manager in Chrome on a Mac, Windows or Linux, Windows Hello on Windows 11 in any browser,
  1Password in Chromium browsers on Windows and Linux through its browser extension, on a Mac in
  Chromium browsers and Safari 26.4 or later through its extension or the macOS passkey sheet, and
  in Firefox 153 or later on a Mac through the macOS passkey sheet, and Proton Pass through its
  browser extension on every laptop row but Firefox's, where the page-start lock kept its wrapper
  ([Laptop creation](#laptop-creation)) — and otherwise through a phone over QR or a security key:
  there is no anchor to catch a wrong value before the account exists, so the local route is
  admitted per manager, browser and OS, never in general.
- **Providers admitted at creation:** iCloud Keychain, Google Password Manager, 1Password, Windows
  Hello on Windows 11 in any browser, Proton Pass on every OS but iOS (on a laptop only through the
  sheet's own Proton Pass option, which calls the extension's wrapper the page-start lock keeps
  aside; on a phone as the system's provider), Samsung Pass on an Android phone in any browser
  (measured in Google Chrome; not over QR, where it failed for a tester), and recognized YubiKey 5,
  Trezor and Ledger security keys. **Refused when the provider surfaces an id we have not
  measured:** LastPass, Bitwarden, Dashlane, NordPass, Samsung Pass on a laptop, Windows Hello where
  Client Hints say Windows 10, Proton Pass on an iPhone or over QR, … . The check runs on the id the
  provider reports, and an absent or all-zero id is admitted, because iCloud reports zeros on iOS
  and Chromium zeros every roaming key's — so where a browser withholds the id the provider check is
  steering rather than a gate, and the backup, PRF and route gates carry the weight. A laptop's own
  password manager is the exception: there the id must name a manager the laptop's row admits, so an
  absent or all-zero id is refused.
- **At rest, the MSK is cached in the clear** in the rollup's wallet database on OPFS and proved
  against the stored account before it is used again (see
  [Where the MSK lives at rest](#where-the-msk-lives-at-rest)).

---

## Why derive the secret from PRF

A randomly generated MSK stored only on the device that made it would **limit the account to that
device**: the random secret would exist nowhere else, so a second device could not reconstruct it
without syncing the raw secret.

Deriving the MSK from the passkey's PRF avoids that device limit:

- The secret is **regenerable from the credential itself** — at login, in a fresh browser, or on a
  new device, re-running the PRF on the same passkey reproduces the same MSK (and therefore the same
  address). No raw-secret sync needed.
- It **uses the passkey's existing sync.** A synced passkey (iCloud Keychain / GPM / 1Password) is
  already available across the user's devices; deriving the MSK from it avoids a second synced
  secret.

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
  gesture, as required by the dual-salt design below. Two is the spec's limit per ceremony, and the
  wallet uses both.

> **Absence is not zeros.** An authenticator without PRF support does not fail the ceremony — it
> succeeds and the PRF result is simply **missing** (`clientExtensionResults.prf` absent). Detect by
> _presence_, never by "is it all-zeros."

---

## How the MSK is derived

```
C   = SHA-256( utf8("obsidion.wallet.msk.prf.salt.v1") )   // the canonical 32-byte salt, frozen
MSK = reduce_mod_r( PRF(credential, salt_slot) )            // reduce 32 PRF bytes into the BN254 field
```

`salt_slot` is `C` or `K(C)`, whichever slot the creating route bound (below); the provider may hash
it again before its HMAC sees it. The wallet never computes the MSK from `C` directly.

- The salt is **pre-hashed to exactly 32 bytes** (`MSK_PRF_SALT`). WebAuthn-L3 says PRF inputs
  SHOULD be 32 bytes, and implementations normalize shorter inputs differently (hash vs pad vs
  pass-through); pre-hashing removes that variance.
- **Never change the salt.** Every account's address derives from the MSK, so a different salt
  silently derives a _different_ wallet for the same passkey. A unit test pins `MSK_PRF_SALT` to
  `SHA-256(MSK_PRF_SALT_LABEL)`. If a new scheme is ever needed, add a `v2` salt alongside and keep
  `v1` for existing credentials.
- The reduction maps the 32 uniform PRF bytes into the field by a plain modulo. That is not uniform
  (a 256-bit value into a ~254-bit field), but it loses well under a bit of min-entropy, which is
  irrelevant for a secret key. The MSK path requires **exactly 32 bytes** — a shorter or malformed
  value is rejected rather than silently reduced. A PRF result is read only from byte data (a
  buffer, a view over one, or a plain list of byte values, which is how a password manager's
  extension can return it); a number, or a list of anything else, is a missing result, never zeros.

The wallet defines the label, the salt bytes, and the accepted-provider AAGUIDs once, in
[`packages/core/src/constants/index.ts`](../../packages/core/src/constants/index.ts), with the salt
pinned by core's own test. The wallet runs the ceremony and the contextualization from
[`@obsidion/passkey-web`](../../packages/passkey-web/README.md). The SDK's `Fr`-typed
`deriveMskFromPrfOutput` reduces the PRF output to the master key, and a shared fixture
([`mskPrfParity.json`](../../test/fixtures/mskPrfParity.json)) pins it to fixed vectors.

---

## The dual-salt problem (provider contextualization)

The subtlety that drives the whole design: **who applies the WebAuthn-L3 "contextualization" step**

```
K(x) = SHA-256( "WebAuthn PRF" ‖ 0x00 ‖ x )
```

before the authenticator HMACs the salt, and **how many times** it gets applied on the way from the
wallet to the credential's secret. The spec says the WebAuthn client (the browser) applies `K`
exactly once. In practice the salt passes through several pieces of software (browser → OS → passkey
manager) and each decides for itself.

The web wallet uses two routes:

- **Platform** — the phone's own browser reading the passkey the phone holds.
- **Cross-device** — a laptop browser asking another device over QR / hybrid transport (or a
  security key over USB / NFC).

What is measured is the **total** number of times `K` was applied, per provider and route: iCloud
Keychain once on both routes; 1Password zero times on the phone and once over QR; Google Password
Manager once on the phone and twice over QR. On an iPhone the browser does not enter into it —
Safari and a native app return identical bytes, and every iOS browser goes through the same OS
passkey layer.

The model that fits every cell (an inference; the split is not observable from outside): the laptop
browser applies `K` once before the salt leaves it over QR, as the spec says a client should, and
the phone forwards what it received. On the phone's own route, iOS applies `K` when routing to
Apple's authenticator and hands a third-party provider the salt **unchanged**. On top of that,
Google Password Manager hashes the salt **once more itself** on every route; iCloud Keychain,
1Password and security keys use whatever they receive.

This section's `K` is applied by the browser or OS, inside the WebAuthn call, and is invisible to
the wallet. The wallet's own `contextualize()` is the same function computed once by us, before the
call, to build `eval.second`; on the QR route the browser then hashes that value again, which is
where `K²(C)` and `K³(C)` come from.

Let `C` be the canonical salt and `A`, `H`, `G` the PRF as evaluated by iCloud Keychain, 1Password
and Google Password Manager. With `eval.first = C` and `eval.second = K(C)`, the wallet receives:

| Provider                | Platform (phone browser)           | Cross-device (laptop over QR)       |
| ----------------------- | ---------------------------------- | ----------------------------------- |
| iCloud Keychain         | first `A(K(C))`, second `A(K²(C))` | first `A(K(C))`, second `A(K²(C))`  |
| 1Password               | first `H(C)`, second `H(K(C))`     | first `H(K(C))`, second `H(K²(C))`  |
| Google Password Manager | first `G(K(C))`, second `G(K²(C))` | first `G(K²(C))`, second `G(K³(C))` |
| Security key (YubiKey)  | — (never local)                    | first `Y(K(C))`, second `Y(K²(C))`  |

Measured in `prf-compat` (2026-06) and `prf-compat-v2` (2026-08/09): the platform column from
phone-browser reads, the cross-device column from Chrome-initiated QR reads on the same credentials,
and the GPM cross-device cell confirmed live on iOS 26.5.2. The phone in every cell is an iPhone. On
Android, Google Password Manager answered a QR read from Windows Chrome with the same pair it
returns in the phone's own browser, with no extra hash (`prf-compat-v4`, 2026-10-09, one run: a
Pixel 7 Pro on Android 16, Chrome 154). Samsung Pass on Android has no row: one Mac Chrome QR read
returned its value and later Mac reads failed. Safari as the laptop side for these iPhone providers,
and a physical security key on the web, are unmeasured (see
[Real-device results](#real-device-results)).

A laptop's own manager reading its own copy is a third column, measured per manager because each is
its own code path, and only the measured cells are admitted at creation
([Laptop creation](#laptop-creation)):

- **Google Password Manager, Chrome on a Mac** (`prf-compat-v2`, 2026-10-08, Intel Mac on macOS
  15.2, Chrome 155): a passkey created on the Mac's own manager and read from the iPhone (iOS
  27.0.1) matched on `first`, the cross-device cell `G(K²(C))` the Mac bound as its `second`. Chrome
  on Windows matched in one run (`prf-compat-v4`, 2026-10-09, Windows 11, Chrome 155): a passkey
  made in the PC's own manager read back the same in both slots on the Android phone above and on an
  iPhone in Chrome (iOS 27.0.1; the harness cannot yet prove the iPhone's own copy answered), and
  the Android-made passkey read back the same on the PC's own copy. The release gate still runs on
  the wallet. Chrome on Linux has no run: it is admitted on the Mac and Windows readings of the same
  manager.
- **Apple Passwords** (`prf-compat-v3`, 2026-10): a Mac reading its own copy of an iPhone-made
  passkey returned the right value 12 of 12 times on 5 Apple silicon Macs at macOS 26.4.1 or later,
  2 of 2 on one M3 Max at 15.7.5 (2026-05) and 3 of 3 on one Intel Mac at 15.8.1 after an in-place
  update (2026-10), and the wrong one 11 of 19 times below 26.4, on Apple silicon and Intel alike,
  and on macOS 15 below 15.7.5 (15.2, 15.6.1, 15.7.4); a fresh 15.8.1 install and a 15.7.7 volume of
  unrecorded lineage, both Intel, read wrong and are parked as test-rig paths. A Mac-made passkey
  read on the iPhone matched 10 of 10, including passkeys made on Macs that read wrong. No Intel Mac
  on macOS 26 has been read. Across a macOS update that fixed their Mac's reads, 2 testers' Mac-made
  passkeys kept their key (2026-10-15). Creation in a Mac's own Apple Passwords is a release gate in
  each browser that admits it ([Real-device results](#real-device-results)).
- **1Password, the browser extension** (`prf-compat-v4`, 2026-10-12, a Mac on macOS 26.4.1, Chrome
  154, extension 8.12.41): a passkey the extension made returned PRF at creation under 1Password's
  id, and read back the same in both slots on the Mac's extension, in an Android phone's own browser
  and in an iPhone's; an Android-made passkey read the same through the Mac's extension and over QR.
  On Windows the extension returned PRF in Chrome, Firefox and Brave (2026-10-10, one machine, no
  read on a second device). The Windows and Linux rows are admitted on those readings: Edge has no
  run, and Linux has a report with no recorded run. In Safari 26.4 (2026-10-13, the same Mac) the
  extension's passkey read the same on the Mac, in an Android phone's own browser and on an iPhone,
  and an Android-made passkey read the same through the extension; the macOS passkey sheet, with
  1Password as the Mac's provider and the extension off, made a passkey under 1Password's id with
  both slots that the same Mac read back. In Firefox 153 (2026-10-15, production's related origin),
  the same sheet made a passkey under 1Password's id with both slots, the same Mac read them back,
  and an iPhone's 1Password over QR read the bound slot. Chromium browsers reaching that sheet, and
  Mac Edge and Brave with the extension, have no run of their own and ride on those. The release
  gates run on the wallet.

What the table says:

- **iCloud Keychain and security keys agree on every route.** Both slots hold the same pair
  everywhere: `K(C)` in `first`, `K²(C)` in `second`.
- **For 1Password and GPM, the cross-device `first` equals the platform `second`.** That is the only
  cell shared between their two routes. The platform `first` appears nowhere in the cross-device
  column: a cross-device reader hashes whatever it sends, so reproducing 1Password's `H(C)` would
  need a SHA-256 preimage. Likewise GPM's cross-device `second`, `G(K³(C))`, appears nowhere in the
  platform column. A wallet bound to either of those cells opens on one route only. GPM on Android
  is the exception: over QR it returns the same pair as in the phone's own browser.
- **No single salt matches every provider on every route**, and **the browser cannot tell which
  provider answered** — an assertion carries no AAGUID, and at creation the id is self-reported and
  sometimes withheld. So the rule cannot be per provider. Sending both salts in one ceremony is what
  lets a reader on any route hold the value it needs; the slot decision below picks, per route, the
  one cell every provider reproduces on the other route.

This is **one passkey, one `CredRandom`, evaluated at two inputs** — not two passkeys. Both PRF
outputs are spoken for by this design: neither slot is a spare secret. For a third-party manager, on
one route a slot is the MSK itself and on the other it is a value the other route can never
reproduce (iCloud and security keys return both values everywhere, but the wallet cannot tell which
provider answered). Any other key that has to be re-derived from the passkey independently of the
MSK needs its own salt pair in its own ceremony, and the same both-candidates check. Keys derived
_from_ the MSK (`deriveKeyFromSecret`) are a different matter and need none of this.

---

## Slot selection, fail-closed, and persistence

An **assertion carries no AAGUID** (the `AT` flag is only set on the _create_ response), and the id
on a create response is a self-reported hint under `attestation: "none"`. So the slot is not chosen
by provider. It is chosen at **create**, from the **authenticator attachment the browser reports**,
and then **persisted** and used as the first guess at every later read:

```
slot = slotForAttachment(attachment):
  "platform"        (the phone's own passkey answered)      → "second"
  "cross-platform"  (a phone over QR, or a security key)    → "first"
  not reported                                              → REFUSE (fail closed)
```

Read across the table above: `second` on the platform route and `first` on the cross-device route
are the two cells every provider reproduces in one of its slots on the other route. For 1Password
and GPM the two bound cells are the **same input** (`K(C)` and `K²(C)` respectively), so an account
made on either route is the same key on the other. For iCloud Keychain the two bound cells differ
(`K²(C)` when made in the phone's browser, `K(C)` when made over QR), so a phone-made and a QR-made
iCloud account are **two accounts** — each still opens on both routes, because iCloud returns both
values everywhere. The two are siblings of one credential: they differ only in the MSK, and since
the credential's public key is committed into the address they share a partial address, so anyone
holding both complete addresses can tell they share a credential (accepted; only one sibling is ever
used). A security key is always a cross-device answer, on a phone too, so it always binds `first` =
`K(C)` and is one account wherever it was made. Google Password Manager on Android returns the same
pair on both routes, so there too a phone-made and a QR-made account are two accounts, and each
opens on both routes.

- **Fail closed is the safety property.** A route the browser declined to name, or a provider whose
  contextualization is unmeasured, would risk a wallet no browser can ever reproduce — silent,
  unrecoverable fund loss. Creation refuses both rather than guess.
- **The provider gate is steering, not a security control.** The reported id is admitted only from
  the measured set (iCloud, GPM, 1Password for a phone passkey; the YubiKey 5, Trezor and Ledger set
  for a security key), and Samsung Pass on the route `samsungPassRouteAdmitted` names: an Android
  phone in any browser, measured in Google Chrome only. A class and an id that contradict each other
  are refused too. A laptop's refusal of Samsung Pass over QR says to sign up on the phone. An
  absent or all-zero id passes, because iCloud reports zeros on iOS and Chromium zeros every roaming
  key's. The id is self-reported, so the backup, PRF and route gates are what actually defend the
  account. The Safari correction leans on it too, and on the transports the browser attests.
- **Persistence.** The chosen slot, the credential and the account's L2 address are written to the
  wallet's local identity map, keyed by credential id. At a read, the record's slot is the candidate
  tried first; the route's slot is the fallback when there is no record; and both candidates are
  always derived (below).

**Route rules.** These apply to every **PRF-reading** ceremony — creation, its chained assertion,
and the sign-in that derives the key. A ceremony that reads no PRF (the public-key resolution
assertion, transaction signing) sends no salts and carries no route check; a laptop's synced copy
may answer those. A laptop creating through a phone or a security key asks for a `cross-platform`
authenticator and refuses a local answer there — a synced copy of the passkey will reach the laptop
and the browser will offer it, so the refusal is the wallet's own check on the response, not
something WebAuthn enforces. A laptop creating on its own password manager
([Laptop creation](#laptop-creation)) asks for a `platform` authenticator and refuses the rest. At
sign-in a laptop admits a local answer and the anchors verify it before commit; the browser's own
prompt is where the device is picked. A phone asks for nothing at creation, so its sheet can offer
its own passkey or a security key held against it, and refuses another device's answer at creation
(a phone user who picks "use another device" in the sheet gets a loud refusal rather than a wrong
slot); on a read, a phone accepts whichever route answered and lets the anchor decide. The device
guess (user agent, Client Hints) only chooses which class to _request_; the attachment on the
response is what picks the slot.

<span id="laptop-creation"></span>**Laptop creation.** A laptop may create on its own password
manager where the browser's Client Hints put it on a measured row, decided once per attempt before
the sheet opens (`laptopCreationFor`): Chrome on Windows and on Linux admits Google Password Manager
and 1Password, and on Windows 11 Windows Hello too (below) (Linux hints carry no OS version, so the
platform's name is its proof of Client Hints, and no Google Password Manager run of its own stands
behind the row); Edge, Brave and another Chromium on Windows and Linux admit 1Password, having no
Google Password Manager, and on Windows 11 Windows Hello too; Firefox on Windows and on Linux admits
1Password, offered only through its browser extension, and on Windows Windows Hello too (Firefox
sends no Client Hints, so the row is read from the user-agent string, ahead of the Client Hints
check that gates the Chromium rows there; a Firefox-compatible fork sending the same string lands on
it too, and a browser posing as Firefox gains nothing, since the provider id and the PRF gate still
decide; Firefox's attachment label is trusted off the Mac, `trustsAttachmentLabel`), and 1Password
ships withdrawn from the Windows row (`WITHDRAWN`), leaving Windows Hello: 1Password's Firefox
extension (8.12.41) gives up on the related-origin requests production makes and hands them to
Firefox, where Windows Hello answers on Windows and only a USB key can on Linux. 1Password stays on
the Linux row anyway, since without it Firefox on Linux can sign up only on a security key; Chrome
on a Mac admits Google Password Manager and 1Password, and Apple Passwords when the hints report
macOS 15 or later (before macOS 15 Apple Passwords returns no key material); Edge and Brave on a Mac
admit Apple Passwords from macOS 15 and 1Password everywhere. No point-release floor applies: the
Apple sync bug (Layer 2) breaks a Mac's read of an iPhone-made passkey, not the Mac's own new one,
and a Mac-made passkey read on the iPhone matched in every run, including passkeys made on Macs that
read wrong. Safari 26.4 or later on a Mac has a row of its own with Apple Passwords and 1Password,
gated on the attachment label Safari trusts from 26.4 (`trustsAttachmentLabel`). Firefox 153 or
later on a Mac has a row with Apple Passwords and 1Password: it is the first Firefox to keep the
provider's id in the creation response (older ones zero it). Its attachment label is not trusted,
which 1Password survives: the Mac's passkey window offers no phone for a creation on this Mac, so a
`platform` answer under 1Password's id is this Mac's, and one without its key is refused with no
follow-up (measured 2026-10-15 on production's related origin: the 1Password app answered through
the Mac's window with both slots at creation, the same Mac read them back, and an iPhone's 1Password
over QR read the bound value, in its `first` cell as the route table says). On that row 1Password's
surface is the Mac's window alone (`extensionWithdrawn`, lifted with the Windows Firefox entry in
`WITHDRAWN`): its Firefox extension (8.12.41) gives up on the related-origin requests production
makes, so the sheet offers no extension-backed 1Password option there. Safari and Firefox cannot
report the macOS version, so on macOS 14 or earlier an Apple answer there brings no key material and
is refused after creation. On a Mac 1Password answers through its browser extension or through the
macOS passkey sheet, under the same id with key material either way, and both are admitted. The
sign-up sheet asks "Where should your passkey live?" and lists the options `signUpOptionsFor`
computes from the row, the phone check (`probePhoneReach`), which extension's script answers the
page's passkey creation (`passkeyExtensionFor`: `none`, `1password`, `bitwarden` or `other`, read
from the `create` wrapper's source text: a call is scripted unless its source is the browser's own
print, `function create() { [native code] }`, which catches a bound function or a Proxy everywhere
but a bound function in Safari; the vendor comes from two markers that survive minified builds, the
word `fallbackRequested` for Bitwarden and the word `hints` for 1Password; a native-printing wrapper
such as Dashlane's is `other`; an own `create` on `navigator.credentials` that is not the browser's
own method is a script's whatever it prints, since Firefox prints an extension's exported function
as a named native; and the page freezes the browser's own `create` and `get` at start, as an inline
script at the top of `<head>` (`nativeLockScript`), so a wrapper assigned later fails and the class
reads `none`; where a wrapper was assigned on the instance before the page's scripts ran
(Bitwarden's and Proton Pass's page scripts run at document start on Chromium) the script puts the
prototype's own method back over it and keeps Proton Pass's aside for the sheet's Proton Pass
option, the backup add and assertions ([Backup passkeys](#backup-passkeys)), never for another pick,
while 1Password's locked accessor, in place before any page script, is skipped; `native_lock_create`
and `native_lock_get` on the telemetry row say which happened) and the refusal count below, each
with a one-line description and its own advice, over one Continue button; with one option left there
is no dropdown, only that option's card. In order: **1Password**, where the script is 1Password's
and the row admits 1Password through its extension (`extensionWithdrawn` unset); **Proton Pass**,
where the row names it and the page-start lock kept Proton's `create` wrapper (`protonKept`), with a
tip under the picker saying the passkey works on this computer through Proton Pass and on an Android
phone with Proton Pass, and not on an iPhone (`protonWarning`); **This computer** (**This Mac** on a
Mac), where the row has a manager other than 1Password and Proton Pass, naming those managers, and
1Password beside them on a Mac row that lists it while no extension-backed 1Password option stands
beside This Mac (the script is not 1Password's, none answers, or the row's extension surface is
withdrawn), since the Mac's passkey window offers it there, and also on a Mac row with 1Password
alone where no extension-backed 1Password option stands beside it, where it saves in 1Password
through the Mac's passkey window and its advice says to pick 1Password there and, where a phone is
reachable, to use the phone if the Mac does not offer it (Apple Passwords in that window is refused,
since the row does not admit it); the phone over QR; and the security key, which the page cannot
detect and so always offers. Only Chromium's own prompt acts on hints, and on Windows no browser
keeps that prompt for a request to another device: Windows owns security keys, so every such request
goes to the Windows passkey window, which offers both devices whatever was asked (Chrome among them,
since an explicit attachment overrides its hints). So in Safari, in Firefox, and in every browser on
Windows (`ignoresHintsFor`) the phone and the key are one option, "Your phone or a security key",
which asks for another device and lets the browser's prompt offer both. Where no phone can be
reached the phone options drop and the key stays. The sheet opens on the option a re-open asks for
(the one a closed prompt ran, a refusal card's retry on the refused option, its phone action on the
phone) or, where that is not offered, its nearest offered kin (one phone option for the other, then
the key; the key for the merged option; 1Password, Proton Pass and This computer for each other);
otherwise on 1Password, else Proton Pass, else This computer where it names the row's other
managers, else the phone, else the key. On `bitwarden` and `other` This computer's advice says to
dismiss any password manager that pops up and use the browser's own prompt (on the Mac-window
option, after its own lines), and while the creation runs, whichever option was picked, a red line
above the running button or spinner says an unsupported browser extension was detected and, if it
opens its own pop-up, to close it and use the native passkey prompt (`extensionWarning`: the sheet
hands it up with the pick, the screen shows it from the first running render until the creation
settles, and never during the browser check, a ticket's sign-in or the claim work after the passkey
exists). The class decides which options show, their lines and where the sheet opens, and nothing
else: it never changes a row's managers, and the answer is still held to the row by its provider id
and the PRF gate. The sheet reads its inputs once per mount, after both probes have answered, so an
extension that appears later moves nothing. On `none`, a Windows or Linux row that lists 1Password
says to install its browser extension and reload, since the Windows passkey window returns no key
material and Linux has no system provider: in This computer's advice on a row with another manager,
and on a row with 1Password alone as a line above the picker, where nothing local is offered and no
Proton Pass option stands in. On Windows and Linux a browser that is not Chrome gets a line over the
picker, above the install line where both show, saying Chrome can save the passkey on this computer
with no QR code, shown only while that system's Chrome row still admits Google Password Manager; it
shows beside Windows Hello too, since Google Password Manager syncs and Windows Hello keeps the only
copy. Everything else keeps phone creation: Safari below 26.4 and Firefox below 153 on a Mac (on
macOS 15 or later, updating the browser can skip the QR code), and ChromeOS. The Chrome rows need
the Google Chrome brand in Client Hints, since Google Password Manager lives only there: a Chromium
that carries Chrome's user-agent token without that brand (plain Chromium, Opera) takes the Edge and
Brave row of its system. A browser that reports the Google Chrome brand without being Chrome cannot
be told apart and takes the Chrome rows; the gates run on Chrome itself. Where another browser on
Windows or Linux keeps phone creation, that line shows too, and a refusal for saving on the computer
says so again. 1Password is admitted by its provider id and the PRF gate, whichever surface
answered. Its browser extension answers inside the page under 1Password's id, with PRF. Its Windows
app, answering in the Windows passkey window under the same id, returns no key material: the chained
assertion is asked as for any creation without it, the value binds if the extension answers that
assertion for the passkey, and otherwise the creation is refused, the passkey left behind. Where
that refusal names 1Password as the manager that made the passkey, on a Windows row that admits it,
the refusal card adds a line pointing at the extension's pop-up, worded by whether the script
answering the page is 1Password's (use the pop-up, or install the extension first); it is advice,
never admission. Another password manager's extension gets This computer with the dismiss line and
the red warning while the creation runs, never the 1Password option; a passkey it saves anyway is
refused by provider id. Bitwarden's extension reads neither the hints nor the attachment, so only
its excluded domains keep it out of a retry: where it answers a laptop sign-up while a script
answers the page, both refusals it gets end with a line saying to add the page's host to Bitwarden's
excluded domains and try again (the refusal's `bitwarden` advice), the provider refusal
(`passkey.providerUnsupported`) under This computer and 1Password, and the route refusal
(`passkey.phoneRequired`) under the phone and the key, since it labels its answer `platform`
whatever was asked. On a related origin Bitwarden can refuse the request before it creates anything
(`passkey.relatedOrigin`, marked `bitwarden` by its message), and that refusal carries the line too;
on wallet.zk.money (2026-10-16) its extension answered the creation and the passkey was refused by
provider id. The line follows Bitwarden's provider id, not its name, which the route refusal drops
where the label is untrusted, and names the page's exact host (`location.hostname`), since Bitwarden
matches excluded domains by exact host and `zk.money` would not cover `wallet.zk.money`. A phone's
refusal carries no such line: the setting exists only in the extension. The auth service counts, per
browser, the creations on this computer refused because a manager the row does not admit answered
while a script answers the page (an unsupported or unnamed manager, an answer from another device,
Apple Passwords withdrawn from the row); 1Password's own missing key material does not count, and an
accepted creation clears the count. Above two, while a script still answers, the sheet stops opening
on 1Password: a row with another manager opens on This computer, whose advice adds a line pointing
at the managers it names, and a row with 1Password alone opens on the phone (the merged option where
the browser ignores hints), or on the security key where no phone is reachable, with a line above
the picker saying why; the 1Password option stays in the list where it is offered. A sheet that
re-opens after a creation made nothing, or on the phone or the key, keeps its option; the re-opened
sheet says why, over the picker (`SheetReopen`): the prompt closed ("Setup didn't finish", offering
the phone only where the sheet is on this computer), or the browser refused the request before any
prompt could open (`isBlockedPromptError`: a `NotAllowedError` back within a second of the request,
as Windows answers while another passkey dialog is open in any browser), where the line says to
close any passkey window open in another tab or browser and try again, and from the second such
refusal in a row adds to try another browser (the run ends with any other outcome, or when the user
leaves the sheet). The count changes no request. On the local route the request asks for `platform`
and keeps the browser's default timeout. This computer names `client-device` and `security-key`
(`LAPTOP_LOCAL_CREATION_HINTS`): Chrome opens its sheet on the first hint, this computer, and naming
a key makes 1Password's extension stand aside for the browser's own managers. The 1Password and
Proton Pass options name `client-device` alone (`LAPTOP_LOCAL_HINTS`), so the extension answers; the
Proton Pass pick alone lets the ceremony call the wrapper the page-start lock kept aside
(`extensionAllowed`). The handle's provenance (`made_on` on a later sign-in) records the route the
option asked for, not the authenticator that answered: This computer, 1Password and Proton Pass
write `*_local`, the phone and the merged option `*_qr`, the key `*_key`. So `*_qr` from Safari,
Firefox or any browser on Windows means "phone or key", and `*_local` may be a security key picked
under This computer, while creation telemetry's `route` keeps the route the answer came back on
(`same_device`, `phone_qr`, `security_key`). The answer is admitted only when it is `platform` (or a
security key, which stays a key on every route) **and** its provider id names a manager the row
admits; an absent or all-zero id is refused (`provider_unnamed`; on a row that admits Windows Hello
the refusal says this PC saved a passkey without the details zk.money needs, most likely in Windows
Hello, and names the row's other managers for the retry, since a Windows Hello without TPM backing
is the one admitted manager measured to withhold its id: on a Windows 11 with an unsupported CPU, in
Chrome 155, it reported an all-zero id and no key material in the prf-compat study on 2026-10-22,
and the wallet's refusal was reproduced there on 2026-11-05), an Apple id on a row that does not
admit Apple — Chromium below macOS 15, Windows — or an Apple answer with no key material on a row
that does is refused after creation (`apple_below_floor`: the orphan passkey is the accepted cost;
the card leads with the phone, says to update macOS and links where Apple Passwords works, and for
the rest of the page load the sheet stops offering Apple Passwords), another device's answer that is
not a key is refused (`local_route_mismatch`), and an unreported attachment is refused as on the
phone route. A `platform` answer binds `second`, the cell the same manager reproduces on the phone.
The backup and PRF gates run as on every route. The chained assertion, when creation returns no key
material, is pinned to the created credential, asked with the same hints, held to `platform`, and
must answer with that credential: a different passkey's key material is never bound to the public
key just made (`passkey.creationIncomplete`, the passkey signalled). On Firefox's Mac row, whose
label is not trusted, an incomplete creation is never followed up, since the copy that just synced
to this Mac could answer it with this Mac's wrong value: an Apple answer gets the Apple refusal and
any other `passkey.creationIncomplete` (`unverified`); a security key keeps its pinned follow-up. An
Apple answer on Safari's row is held to the same rule (`appleKeyAtCreation`): Safari cannot say
which macOS it runs on, and its label was measured on one Mac. Each row is a release gate run on
real managers before it ships to users, and a row that fails its gate is withdrawn per manager
(`WITHDRAWN`), which drops the manager from the row and turns the sheet back to phone creation when
the row has none left. Windows Hello is admitted on the Chromium Windows rows where Client Hints say
Windows 11 (`windowsReleaseFromHints`), and on Firefox's Windows row on every release, since Firefox
sends no Client Hints and its user-agent string says Windows NT 10.0 on both: a Windows 10 answer
there brings no key material and is refused after creation, the passkey left behind. The measurement
is Chrome's: in Chrome 155 on Windows 11 (2026-10-23) its hardware authenticator made a
user-verified, device-bound passkey, returned 32 bytes of PRF at creation with no second prompt, and
a read naming the passkey and a discoverable read each returned the same value. Edge, Brave, another
Chromium and Firefox reach the same Windows passkey window and are admitted on the same terms
without a run of their own; one that fails its release gate is withdrawn from its row (`WITHDRAWN`).
1Password's Windows app, answering in the same Windows passkey window under its own id, keeps its
rule above. Windows Hello keeps the only copy, as a security key does, so it is exempt from the
backup gate (`prfOutputFor`'s `deviceBound`) while the PRF gate and `userVerification: "required"`
still apply; This computer names it after Google Password Manager and carries a tip, like the key's,
saying the passkey lives on this computer only and a Windows reset or a new computer deletes it
(`helloWarning`). The sign-up records the backup flag unset, so Settings rates the account's
protection Poor until a backup passkey is added ([Backup passkeys](#backup-passkeys)); since the add
sits behind `VITE_BACKUP_PASSKEY_SETTINGS`, a build without the flag takes Windows Hello off every
row (`withdrawnManagers`). Where the hints say Windows 10, whose Windows Hello gives no key
material, the rows leave it out, and on Chrome's row, the one with This computer left, its advice
says so before the prompt (`windows10`). By reports Windows Hello returns key material only from
Windows 11's February 2026 update; an answer without it is refused with copy that says so and names
the row's other managers. Proton Pass is listed last on every laptop row and admitted only through
its own option (`protonPassAdmitted`): the option shows where the lock kept the extension's wrapper,
its pick alone calls that wrapper, and a Proton answer to This computer or 1Password, or on a row
that does not name it, is refused by provider id with copy that names the sheet's Proton Pass
option. The Firefox rows withdraw it (`WITHDRAWN`): Firefox prints the wrapper as a named native, so
the lock keeps nothing there and no creation can reach the extension. The passkey syncs, so the
backup gate holds, but Proton's iPhone app returns no key, so the option's tip says where the
passkey works, and Settings rates the account's protection as any synced passkey's
([Backup passkeys](#backup-passkeys)); without `VITE_BACKUP_PASSKEY_SETTINGS` the build takes Proton
Pass off every row, with Windows Hello, and refuses it on a phone too (`withdrawnManagers`, handed
to the driver). An answer without key material is refused with copy that names Proton Pass and the
row's other managers. Under Continue the sheet links to the help page's list of the passkeys that
work ("How passkeys work on zk.money"). Each option also carries the managers behind it
(`supported`: This computer the row's managers other than 1Password and Proton Pass, with 1Password
added on a Mac row that lists it while no 1Password option stands beside This Mac, or 1Password
alone where This Mac goes through the Mac's passkey window; 1Password itself; Proton Pass itself;
the phone the three managers a phone creation admits; the key the YubiKey 5; the merged option all
four), never shown, which the wallet's ceremony gate compares when an early pick is re-checked.

**Safari's mislabel.** macOS Safari from 18.6 up to 26 reports a phone-over-QR or security-key
answer as `platform` ([thread 749424](https://developer.apple.com/forums/thread/749424),
[thread 720288](https://developer.apple.com/forums/thread/720288)). On a laptop whose user agent
reports that window, a creation answered with a measured phone provider's id (iCloud Keychain,
Google Password Manager, 1Password) whose transports include `hybrid` is read as `cross-platform`
before any check, so it binds `first` as Chrome does: for each of the three that is the cell a
Chrome-initiated QR read reproduces. The transports say what the credential can be reached over, not
which route answered: `hybrid` marks a syncable passkey and keeps a security key out, while the
provider id is the only route evidence and is self-reported, so a manager reporting a measured id
from its local copy would pass and bind a cell no QR read reproduces. That is the accepted limit of
the gate, and why the real-device gate records the provider actually chosen. In practice no such
local answer reaches it: Google Password Manager is not a Safari provider, and 1Password's browser
extension stands aside because every laptop creation over the phone route names a security key
(inside the window Safari gets no local route, so it never sends the hint list that lets a manager
answer). Inside the window the route check cannot refuse such a creation; the provider, backup and
PRF gates are what remain. An absent or zero id, an unmeasured provider's, or transports without
`hybrid`, are left as they were: a local answer that cannot be told from a phone's would bind a cell
no QR read reproduces, and a key has no second copy. The chained assertion is never corrected. It
names the credential but not the device, and by then the new passkey may have synced to this Mac,
whose macOS may read it divergently with no anchor to notice, so a corrected creation whose response
lacks key material or flags is refused (`passkey.creationIncomplete`) and its orphaned passkey
signalled, rather than followed up. At sign-in on the same window a laptop's answer is read as
`cross-platform` too, this Mac's own synced copy among them, since an assertion cannot say which
device answered. That is the one place the "never read a laptop's synced copy" mitigation is
relaxed: the anchors decide what the answer opens, and a diverged value matches neither slot and is
refused. The window is on the reported version only. It proves nothing about who answered, admits a
desktop-mode iPad or a WebKit-family browser sending Safari's string, and closes neither the
responder-side phone divergence nor the Mac's own reader-side divergence.

What the browser can attest is the attachment, the backup-eligible flag and the transports the
authenticator supports, so what the wallet enforces on a laptop is "an authenticator that is not
this device, and either backup-eligible or a security key". It cannot prove a phone answered, and it
checks eligibility, not whether a backup has happened. A laptop creation's hints follow the sign-up
option picked. The phone names both routes the policy accepts there, a phone over QR first and a
security key beside it (`hybrid`, `security-key`), and so does Safari's and Firefox's merged "phone
or a security key" option, which those browsers' prompts do not steer by; the key names the key
alone (`security-key`). Naming the key is what keeps a password manager's extension from answering a
creation on the laptop, so This computer names it too, after this computer (`client-device`,
`security-key`). The 1Password and Proton Pass options name this computer alone (`client-device`),
so the extension answers; the Proton Pass pick alone may call the wrapper the page-start lock kept
aside. The e2e build sends no hints at all ([Test mode](./README.md#test-mode)). At sign-in a laptop
picks no route: the sheet is asked to open on this computer's copy first (`client-device`), and a
security key is named beside it only for a credential this browser recorded as one, so a password
manager's extension answers for a synced passkey and stands aside for a key; the browser's own
prompt offers the rest. Where the page-start lock kept Proton Pass's wrapper aside, every assertion
that names this computer — a sign-in, an unlock, a signature, the backup add's follow-up read — goes
to that wrapper, which hands the request to the browser's own prompt when it has nothing to offer; a
request steered to the phone stays the browser's ([Backup passkeys](#backup-passkeys)). A sign-in
hint is advisory only — the browser lists every passkey it can reach and cannot be made to open on
one device — so the wallet does not promise one. A phone's creation names its own passkey and a
security key (`client-device`, `security-key`), never `hybrid`.

A security key is told from a phone at creation by those transports: another device's answer listing
only physical transports (USB, NFC, Bluetooth, smart card) is a key, skips the backup gate because
it holds the only copy by design, must still return PRF, and binds `first` like any cross-device
answer. An empty list beside an id attested as all zeros is also a key: that is the shape Chrome
reported for a Trezor under `none` attestation (2026-10-21), and the rule is a compatibility
heuristic bounded by the browsers measured. Anything less certain — a transport the wallet does not
know, no list at all, an empty list beside a reported id — counts as a phone and meets the gate. An
assertion carries no transports, so at sign-in a passkey from another device that cannot be backed
up is accepted when PRF works and the anchors below decide what, if anything, it opens; the device's
own answer is still refused, except on Windows, where creation admits Windows Hello
(`candidatesFrom` takes the browser's OS family). That same answer shape (another device, no backup)
is what a browser that never created the key has to go on, so every sign-in, unlock and signature
that sees it keeps USB, NFC and smart card as the credential's transports and, where this browser's
record for it carries no list from creation, writes them beside the record as a best-effort hint.
Never `ble`: Chrome reads it as the phone route and opens its own chooser again. A signature sends a
hardware key's transports so the browser's sheet opens on the key instead of asking where the
passkey is; a synced passkey's signature sends nothing, so the copy on this device can answer. A
signature steered by that inference that ends without an answer, for any reason, drops the
inference, so the next attempt is unsteered; a steer from a creation list is never dropped. On a
laptop the same assertions also record, beside the record, where a passkey last answered from:
another device with a passkey that can be backed up (in practice a phone over QR, though the answer
cannot prove it), or this computer where the browser's label can be believed. It changes no request.
It decides one thing: while the last answer came from another device, the review step of a send,
paylink, withdrawal or claim to Ethereum, and the screen each transaction then waits on, say the
copy on this computer may answer instead, beside at most three signature attempts in all, until the
user dismisses the line. A record known to be a hardware key, and an iCloud Keychain passkey on a
laptop that is not a Mac, never get the line, since no copy can exist there. A sign-in on `/enter`
starts on a screen, on laptop and phone alike, once the arrival probe has found no cached key (a
cached key still reopens the wallet with no screen and no prompt). The screen lists every account
this browser remembers — the identity-map records that carry a claimed tag, newest first, five
visible and the rest scrolling — and a click on one pins the prompt to that record's credential,
sending its transports when they name only physical routes (a security key opens on USB; a synced
passkey's `hybrid`/`internal` list is dropped, since it would hide the local copy). Below the list a
tag field resolves as it is typed, over the cached-tuple resolver, and Login holds the prompt to the
credential ids the tag's L1 account installed — a sign-up key's raw id, a backup key's id appended
behind its sealed envelope (`candidateCredentialIds`, below), so a passkey the browser cannot list
still answers; a tag the list already shows is not read — the field says so, and that row is the way
in. "Show passkeys" is the open request — no credential named, no transport restriction — so the
browser's own chooser lists whatever holds the passkey: this computer's synced copy, a phone over
QR, a security key. Whichever way the prompt opened, the anchors decide whichever answers. Every
prompt opens on the screen's own tap: the screen enables its actions only once the manifest is read
and the one cache proof has settled, and a tap-driven entry never restores the cache on its way to
the prompt. A failure card offers Back to the screen and the cancel; the certain wrong-key verdict
offers no retry, since the same local copy would answer again. On a Mac it leads with Use my phone,
which re-runs the last sign-in (open or pinned) steered to the phone: the cross-device hints, no
`internal` transport for a known credential, no cached key answering, and, where the browser's label
for which device answered is trusted (`trustsAttachmentLabel`, outside the Safari mislabel window),
this computer's answer refused as `passkey.phoneRequired`; on Safari before 26.4 and Firefox the
answer is left to the anchors, and the attempt's observation names no device class, so it never
earns the certain verdict again. "No wallet for this passkey" leads with it too on a Mac when the
answer was not known to be another device's (`macCopyMayBeWrong`, which also rules out a record
naming another manager), Show passkeys stays beside both, and a phone attempt that offered nothing
keeps a retry on the phone. Off a Mac the wrong-key card offers Show passkeys. On a Mac, the cards
the Apple bug may explain also suggest a macOS update, worded by the reported version: the plain
line below the measured floors on Chromium, a conditional one where no version is reported, none at
or above the floors. An unlock names the session's own credential, as it always has; on a Mac its
wrong-key card leads with Use my phone, the same unlock steered to the phone, which keeps the
session. Creation refuses a passkey whose backup flag is unreadable, a provider outside the measured
set (naming it where the id is known), a provider that returns no PRF at all, and a provider that
evaluates only one salt and left the bound slot empty.

Before any of that, a laptop is asked whether this browser can reach another device. A browser that
reports no route to a phone still starts the ceremony, because it can reach a security key over USB,
and the steps name the key instead of showing a QR code. Only a browser below the desktop floor
(Safari before 26, Firefox before 139) is refused outright, and only at creation: a sign-in there
still runs, and the browser's prompt offers this computer's own copy or a security key. These rules,
the gates, the refusals and the WebAuthn wrapper live in
[`@obsidion/passkey-web`](../../packages/passkey-web/README.md) (`src/policy/`, `src/ceremony/`),
which the wallet composes: the wallet keeps its anchors, identity map and key cache and takes the
ceremony sequence and every decision in it from the package.

### Anchors on the web

The passkey's public key is settled before any candidate is derived, because the address depends on
it: the key comes from this browser's record for the credential, the keys a by-tag sign-in reads off
the tag's L1 account, the key registration installed on a candidate's L1 OxideAccount (when exactly
one of the signature's two candidates is installed there), or a second assertion that recovers it
from the two signatures. Every candidate address below is then `deriveAccountAddress(msk, [key])`
with that one key. A candidate is committed only when exactly one candidate is named by the first
anchor tier that answers. A browser that already holds the account has its own record (the local
identity map: credential → L2 address, slot), and that address is authoritative. A browser that has
never held it has one chain anchor: the L1 Registry record registration wrote for the OxideAccount
the candidate's bootstrap key predicts, which carries the account's L2 address. The account contract
is private and never publicly deployed, so nothing on L2 can be looked up. The L1 account's enrolled
passkey list (the r1 key registration installs, with the credential id as its metadata) names a
credential, not an L2 address, so it cannot anchor either; it only picks the signing key. Two
candidates named is an ambiguity error; none is "no wallet found"; a probe that cannot answer
aborts. In every non-answer during resolution nothing is committed and nothing is written. A
nameless account has no Registry record and therefore opens only on a browser that already holds its
record, or through account-service's claim ledger once its signup has claimed a tag (below).

The launch campaign's hand-off (`/claim/:handle?entry=passkey`) closed with the campaign. Its
material named the PRF slot the campaign signed the user up under. The wallet now accepts no
hand-off: the campaign's hosts send every page to the wallet with only an invite and `utm_*` tags. A
passkey the campaign made enters through `/enter` like any other passkey, and the anchors decide
which account it opens.

The last tier is account-service's claim ledger. A signup files its tag claim under its bootstrap
key when it reaches the deposit address, long before the registration lands on-chain, and the launch
campaign reserved its tags through the same ledger, so a passkey whose signup claimed a tag and
never registered is still named. The wallet asks `POST /domain/reservation` about each candidate's
key, signed by that key over a timestamped preimage the server refuses more than 300 seconds from
its clock; a key with any claim anchors, whatever the claim's status or deadline, and none is
absent. A claim row becomes eligible for account-service's retention sweep only once its deadline
and its creation are both more than a day past, so this tier names a signup for at least the claim
window. The tier is only reached when every earlier tier named no one, and in account-service test
mode — where every web claim shares one keyId, so both candidates would look like the holder — it is
left out. Any non-answer (an outage, a freeze, a rate limit, a missing route, a malformed reply, a
reply slower than 15 seconds) aborts like every tier, and the refusal still offers "Find my passkey
by tag". What account-service learns is each candidate's bootstrap address with a possession
signature, so it learns the sibling's address; it never receives the credential id, the passkey's
public key, a PRF output or an L2 address. A compromised or buggy account-service can name the
sibling, and the browser keeps that choice for later sign-ins.

The account the ledger names is nameless, so the entry screen asks account-service again for the
committed key — adopting can reload the page, and after a reload this browser's record, not the
ledger, is what names the key — and a claim is a card: the tag is held, the signup never finished,
and its way on continues that signup at `/claim/<tag>?resume=1`. The tag is the attempt's own when
it names a claim; otherwise the user types it on the same confirm step a registered account uses,
checked against the claimed name hashes, and the card follows. That check catches a mistyped tag,
not a lying server: the hashes come from the same account-service. The re-check runs for any
nameless account, never in test mode, and it runs after the commit: a failure there leaves the
account committed behind the network refusal, and its retry asks account-service again without
another passkey prompt.

"Find my passkey by tag" (`/enter`) is the same contract with a public hint. A sign-in prompt that
closed without a passkey, or a passkey no anchor names, offers the tag; the wallet reads the tag's
account on L1, takes the credential id from the metadata of its enrolled r1 key, and asks the
browser for that one credential (`allowCredentials`) with its on-chain public key as the `pk` hint.
Anyone can install any bytes as metadata on their own account, so the hint is checked (the key must
be one the assertion's signature recovers to, and must match this browser's own record when one
exists) and then the usual anchors decide which account the passkey opens; the tag's own L2 address
only words the refusal. The lookup and the prompt each run under the user's cancel, and the account
commit is the point of no return: an entry reported after a late cancel still completes.

### Real-device results

Pending. The release gate is the matrix below, run on real devices and recorded here with dates and
OS versions; mandatory cells block release, the Android cell becomes an unsupported combination the
wallet refuses if it fails.

| Provider · phone OS               | Create on phone, open on Mac Chrome and Mac Safari over QR                                                                                                                                                                          | Create on Mac over QR, open in the phone's browser                            | Create on phone, open on the Mac's own synced copy                                                                                                                                                                                                                                                                                      | Mandatory |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| iCloud Keychain · iOS 26.x        | —                                                                                                                                                                                                                                   | —                                                                             | — (right on 26.4.1 or later, and on 15.7.5 or later within macOS 15 after an in-place update; wrong on 26.0–26.3 and on macOS 15 before 15.7.5, where verify-before-commit shows the wrong-key card; 26.4.0 unmeasured)                                                                                                                 | yes       |
| 1Password · iOS 26.x              | —                                                                                                                                                                                                                                   | —                                                                             | 2026-09-18 ✅ Mac Chrome: PRF returned, a transaction signed (the Mac surface that answered and the phone OS unrecorded); 2026-10-07 ✅ a Mac through the macOS passkey sheet with 1Password as its provider (account made over QR); 2026-10-12 ✅ a laptop Chrome through the extension opened an account made in iOS Chrome (staging) | yes       |
| Google Password Manager · Android | —                                                                                                                                                                                                                                   | —                                                                             | — (Chrome on a Mac signed into the same account)                                                                                                                                                                                                                                                                                        | no        |
| Samsung Pass · Android            | 2026-10-30 ✅ Mac Chrome 155 read the bound value in `first` (Galaxy SM-F971B, Android 17, made in Chrome 155); 2026-11-06 ❌ a tester's Galaxy gave Mac Safari no PRF (`passkey.noPrf`); Mac Chrome also failed (error unrecorded) | 2026-11-06 ❌ Mac Safari: no PRF on the read after creation (`passkey.noPrf`) | n/a (Samsung Pass keeps no copy on a Mac)                                                                                                                                                                                                                                                                                               | no        |

Laptop creation in Apple Passwords, and in 1Password through the Mac's passkey window, runs the
other way, a Mac making the passkey and the phone reading it, owner-run. Pass = a `platform` answer
(on Safari and Firefox, whether the creation response carried the key; on Firefox, the raw label),
the slot bound `second`, the phone opening the account from the cell its route puts the Mac-bound
value in (`second` for Apple Passwords, `first` for 1Password over QR), and the same Mac opening it
again in a fresh browser profile a day later. A Mac-made passkey must also keep its key across a
macOS update: an Apple silicon Mac from 26.0–26.3 to 26.4.1 or later, an in-place macOS 15 update to
15.7.5 or later, and an Intel Mac; 2 testers' passkeys kept theirs (2026-10-15).

| Browser · macOS                                           | Attachment label | Bound slot | Phone opens the account                                                                    | Fresh profile a day later | Result                                                                                  | Date       |
| --------------------------------------------------------- | ---------------- | ---------- | ------------------------------------------------------------------------------------------ | ------------------------- | --------------------------------------------------------------------------------------- | ---------- |
| Chrome · macOS 15 below 15.7.5                            | —                | —          | —                                                                                          | —                         | pending                                                                                 | —          |
| Chrome · macOS 26.0–26.3                                  | —                | —          | —                                                                                          | —                         | pending                                                                                 | —          |
| Chrome · 15.8.1, Intel, updated in place                  | —                | —          | —                                                                                          | —                         | pending                                                                                 | —          |
| Edge                                                      | —                | —          | —                                                                                          | —                         | pending                                                                                 | —          |
| Brave                                                     | —                | —          | —                                                                                          | —                         | pending                                                                                 | —          |
| Safari 26.4 or later                                      | —                | —          | —                                                                                          | —                         | pending                                                                                 | —          |
| Firefox 153 or later                                      | —                | —          | —                                                                                          | —                         | pending                                                                                 | —          |
| Firefox 153 or later · 1Password through the Mac's window | `platform`       | `second`   | ✅ 2026-10-15, the iPhone's 1Password over QR (console run on production's related origin) | pending                   | pending                                                                                 | 2026-10-15 |
| Firefox 153 or later · 1Password through its extension    | —                | —          | —                                                                                          | —                         | pending (not offered: the extension gives up on production's related origin in 8.12.41) | —          |
| Chrome · macOS 14                                         | —                | —          | —                                                                                          | —                         | pending (expected: refused after creation, `apple_below_floor`)                         | —          |

Also to record: the prompt count on the laptop creation route (whether hybrid `create()` returns PRF
or the chained assertion runs), a physical YubiKey 5 creating on a laptop and reopening on another
laptop, that an iPhone in "request desktop site" mode and an Android tablet are classed as laptops
(their own passkey is refused at creation; another device or a security key is accepted), and on the
synced-copy cells which device the browser's prompt offered first.

The Safari mislabel correction has its own gate, pending: on a Mac Safari inside the 18.6–26 window
with an iPhone on iCloud Keychain, (1) whether the signup sheet offers this Mac's own passkey; (2) a
signup over QR with exactly one prompt, the environment record showing the phone provider's id,
`hybrid` among the transports and a label other than `cross-platform`, and the stored slot `first`;
(3) a sign-in in a fresh Chrome profile over QR that opens the same account with the recovery
committed on `first`; (4) the same from the phone's own browser; (5) an uncached Safari sign-in over
QR that opens the same account, with the first assertion's raw label; (6) no longer applies: it
tested the launch campaign's hand-off, which closed; (7) steps 2 to 5 again with 1Password, and with
Google Password Manager, as the phone's provider; (8) on macOS Safari, the sign-in screen's two taps
— a remembered account's row, and a typed tag's Login — each opening exactly one prompt, with no
read between the tap and the prompt. Record Safari, macOS and iOS versions and the provider chosen
on the phone. Cells not run are marked so. Steps 1, 2 and 7's signups no longer apply: a laptop
Safari below 26 is refused before creating (Floors, below), since 18.6 was measured to return no PRF
at creation and to label the follow-up assertion `platform`; the sign-in steps still do, for
accounts made elsewhere.

---

## Determinism: what "same key everywhere" really means

PRF is deterministic — but "the same passkey gives the same MSK on every device" has **two
independent failure layers**.

**Layer 1 — contextualization (a design problem, handled by dual-salt).** The same passkey yields
different values on different routes for third-party providers (table above). Dual-salt plus a
route-bound slot handle it at creation; every read evaluates both slots and verifies the derived
address against an anchor before committing. A route that can never reproduce the bound value fails
closed at that check.

**Layer 2 — divergent reads (an Apple bug, mitigated but not fixed).** For a _synced iCloud
Keychain_ credential, the spec says PRF must be byte-equal across devices (`CredRandom` is
per-credential, constant). In practice some OS versions produce a value for the "same" credential
that matches **neither** slot. Two classes are documented:

- **Reader-side, a synced copy on a Mac.** A Mac on **macOS 26.0–26.3** or **macOS 15 before
  15.7.5** reading its synced copy of a credential minted on an iOS 26.x phone diverges
  intermittently (per-credential, not per-version: one tester recovering three credentials on a
  single 26.2.0 Mac had one diverge and the rest match). macOS 15.7.5 and 26.4 shipped the same day
  (2026-03-24; 26.4.1 on 2026-04-09) and Apple's notes say nothing about it; the floors are what was
  measured. **Tahoe: 26.4.1 is the first version measured right**, 12 of 12 reads on 5 Macs, all
  Apple silicon (`prf-compat-v3`, 2026-10); 26.4.0 is unmeasured. **Sequoia: 15.7.5 is the first
  version measured right**, 2 of 2 reads on one M3 Max (2026-05), and an Intel Mac read right 3 of 3
  on 15.8.1 once its 15.2 system was updated in place (2026-10); no in-place read exists between
  those two versions. Below 15.7.5, Apple silicon read wrong on 15.6.1 and 15.7.4 and Intel on 15.2.
  At or above it, the same Intel Mac read wrong on a fresh install of 15.8.1, and a 15.7.7 volume of
  unrecorded lineage read one passkey right and one wrong; whether the update or the time since
  creation corrected the in-place copy is not settled. Intel Macs on 26.4 or later are unmeasured. A
  Mac-made passkey read on the iPhone matched in every run, including passkeys made on Macs that
  read wrong. Every divergent read in the `prf-compat` samples matched neither slot, so
  verify-before-commit catches it.
- **Responder-side, a phone answering a QR.** An iPhone on **iOS 18.0–18.3** answering a hybrid
  request returned a different value than it returns locally
  ([Apple forum thread 764730](https://developer.apple.com/forums/thread/764730)); fixed in iOS 18.4
  / macOS 15.4 ([thread 774112](https://developer.apple.com/forums/thread/774112) covers the
  Safari-initiated side).

**Direction: iPhone-minted, Mac-read only.** `prf-compat-v2` ran the opposite direction —
credentials minted on a Mac and read on an iPhone — and saw no divergence; every divergent read in
both studies was an iOS-minted credential read on a Mac. Create side: in the `prf-compat` sample
nearly every divergent read came from an iOS 26.x-minted credential; one iOS-18-minted credential
diverged too (`dapper-lotus`, macOS 15.6.1, 2026-07), so the create-side iOS version is not a floor.
A forum report of an iOS 18.6.2 phone diverging on an iOS 26.5.2-minted passkey — and matching after
upgrading — shows the reader-side pattern is not Mac-only. 1Password and GPM have not been observed
to diverge; their cross-route differences are Layer 1, and their failures are no-PRF or no-sign-in
(below). The samples are small (~8 affected users, ~18 in-window recoveries), so treat the version
boundaries as well-supported, not exhaustively pinned.

The bug is real but **undocumented** by Apple (no release-note / CVE entry); two Apple engineers
confirmed on the forums that PRF "should be identical." It is silent, OS-version-dependent, and
per-credential — the lethal class for a key derived solely from PRF.

**Mitigations:**

1. **_Create_ from a laptop's own manager only where that read was measured right; a sign-in read is
   verified.** Creation binds with no anchor to catch a diverged value, so a laptop mints on its own
   manager only on the rows in [Laptop creation](#laptop-creation) — Apple Passwords on a Mac from
   macOS 15, where the new passkey is the Mac's own and the reader-side class does not reach it,
   Google Password Manager in Chrome — and otherwise through a phone (QR-to-phone tunnels CTAP2 to
   the original authenticator) or a security key. On its own that only removes the reader-side
   class: the responder-side class (iOS 18.0–18.3) still applies, and for third-party managers the
   cross-device route returns the Layer-1 value, not the local one. A sign-in read is different: the
   anchors catch a diverged value before it commits, so a laptop may read its own copy there and the
   user picks it. Divergence is named with certainty where this browser holds the account's own
   record (or on the unlock path), and on a pinned sign-in by tag when the pin's own evidence leaves
   nothing else to be wrong: the answer's key matched the account's installed key, this computer
   answered, both slots were evaluated, and the account holds one key, so that key is its root. The
   plain (unpinned) diagnosis still never asserts divergence, since the chain marks no root and a
   listed key that reproduces nothing could be a non-root one; there, the phone route is the answer.
   (Directional: hybrid can pull a credential _out of_ a phone, never out of a laptop.)
2. **Verify, don't assume** — see [Recovery](#recovery-verify-before-commit): the wallet re-derives
   candidate MSKs from both slots and checks the resulting address against a stored or on-chain
   anchor _before_ committing, so a diverged or wrong-route PRF fails loud instead of binding a
   wrong key. This is the mitigation that holds regardless of which class or version is involved.
3. **OS floors where the version is observable.** A macOS floor is enforceable only on Chromium,
   whose Client Hints carry the full version. Creation needs none for the reader-side class, which
   never reaches a Mac's own new passkey: Chromium keeps macOS 14 and earlier off Apple Passwords,
   which returns no key material there, and Safari and Firefox, which freeze the reported macOS
   version, refuse such an answer after creation. A sign-in leans on verify-before-commit instead of
   a floor, and on a Mac the sign-in cards suggest a macOS update. On the phone the floor is iOS
   18.4, and it is a warning rather than a block: over QR the wallet cannot see the phone's version
   at all, and the phone's own browser freezes the iOS token too, so verify-before-commit is the
   backstop there as well.

> **Practically:** a laptop creates on its own manager only on a measured row and otherwise on a
> phone or a key, a sign-in evaluates both salts and commits only a candidate an anchor names, and
> the user picks which device answers ([web policy](#slot-selection-fail-closed-and-persistence)).

---

## Known PRF issues

Four distinct failures have been measured or confirmed. They are different problems with different
symptoms; a reader that conflates them will apply the wrong fix.

| #   | Issue                                                | Where it shows                                                                                                                                                                                                                                                                                                                                                              | Symptom                                                                                                                                                                                                                                           | Fix / status                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | How the wallet handles it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| --- | ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **Reader-side divergence** (Apple `CredRandom` sync) | A Mac reading its synced iCloud copy of a credential minted on iOS 26.x, on macOS 26.0–26.3 or macOS 15 before 15.7.5 (26.4.0 is unmeasured and stays out; a fresh macOS 15 install read wrong above the floor too). iPhone-minted, Mac-read only: Mac-minted credentials read on iPhones never diverged (`prf-compat-v2`). One forum report of an iOS 18.6.2 phone reader. | PRF matches **neither** slot; intermittent per credential. Measured in `prf-compat` (7 of 7 affected users, ~88% of in-window recoveries).                                                                                                        | Apple, undocumented; 15.7.5 and 26.4 shipped the same day. First versions measured right: 26.4.1 (12 of 12 reads, all Apple silicon) and 15.7.5 (one M3 Max, 2 reads; an Intel Mac right on 15.8.1 after an in-place update, 3 reads; no in-place read between). Wrong below those: Apple silicon on 15.6.1 and 15.7.4, Intel on 15.2. Wrong at or above, on Intel: a fresh 15.8.1 install, and a 15.7.7 volume of unrecorded lineage (one right, one wrong). Intel Macs on 26.4+ are unmeasured. Not observable in Safari 26 (frozen version token).                                                                                                                                                                                                                                                                                             | Not a creation concern: a laptop's own new passkey is Mac-minted, so laptop creation in Apple Passwords needs only macOS 15 ([Laptop creation](#laptop-creation)); at sign-in the user may pick the local copy, and verify-before-commit refuses a diverged value wherever one appears. Divergence is named with certainty where this browser holds the account's own record (or on the unlock path), and on a pinned sign-in by tag whose key matched, was answered by this computer, was evaluated on both slots, and is the account's only key; the unpinned tag diagnosis never asserts it, since the chain marks no root. On a Mac the card leads with a sign-in steered to the phone, and the Mac sign-in cards suggest a macOS update. |
| 2   | **Responder-side divergence over hybrid**            | An iPhone on iOS 18.0–18.3 answering a QR / hybrid request.                                                                                                                                                                                                                                                                                                                 | The phone returns a different value over hybrid than it returns locally. [Apple thread 764730](https://developer.apple.com/forums/thread/764730); the Safari-initiated side in [thread 774112](https://developer.apple.com/forums/thread/774112). | Fixed in iOS 18.4 / macOS 15.4.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Over hybrid the wallet cannot see the phone's version, so verify-before-commit is the backstop; the phone's own browser shows an iOS 18.4 warning.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| 3   | **No PRF at all** (1Password's Windows app)          | 1Password's Windows app answering in the Windows passkey window, instead of its browser extension.                                                                                                                                                                                                                                                                          | The ceremony succeeds and `prf.results` is absent. Measured 2026-10-10 on Windows 11 in Chrome, Firefox and Brave, a passkey the extension had made included. Not a wrong value — nothing to derive from.                                         | Provider-side and surface-specific: the browser extension returns PRF for the same passkey, and a laptop sign-in through it opened a phone-made account on staging (2026-09-18, 2026-10-12). On a Mac the macOS passkey sheet with 1Password as its provider returned PRF on a wallet sign-in (2026-10-07) and, in Safari (2026-10-13) and Firefox (2026-10-15), made a passkey with both slots that the same Mac read back, the Firefox one read by an iPhone's 1Password over QR too; Chromium browsers reaching that sheet are unmeasured. The nine Mac-browser reads without PRF that `prf-compat` recorded in 2026-06, and the `prf-compat-v2` reading of 2026-10-08, were a harness misread: it counted only `ArrayBuffer` results, and the extension returns its bytes as a plain list. The phone-side 1Password app returns PRF normally. | A laptop sign-in lets either surface answer for a synced passkey (no security key is named); an answer without PRF is refused with the no-PRF card, which on Windows points at the extension. Absence anywhere else is a hard stop, never zeros.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 4   | **No PRF from Apple Passwords on an older Mac**      | A Mac on macOS 14 or below, or Chrome before 132, answering from its own iCloud Keychain copy.                                                                                                                                                                                                                                                                              | The ceremony succeeds and `prf.results` is absent. Production telemetry since launch (as of 2026-10-07): 3 laptop sign-ins on macOS 14, Chrome 150 and 154, ended `no_prf`.                                                                       | Apple and Chromium: Apple Passwords gained PRF in macOS 15, reached from Safari 18, Chrome 132 and Firefox 139.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | No macOS or Chromium floor at sign-in: the user gets the no-PRF card and can answer from a phone over QR. Laptop creation on Chromium never asks Apple Passwords below macOS 15; on Safari and Firefox, which cannot report the version, an Apple answer with no key material is refused after creation ([Laptop creation](#laptop-creation)).                                                                                                                                                                                                                                                                                                                                                                                                |

Not on this list because it is not a bug: the route-dependent contextualization of 1Password and GPM
(Layer 1). A report filed as FB22434584 (GPM on iOS 26.3.1 answering Windows Chrome over QR) is that
difference, not divergence.

---

## Supported passkey providers

The browser routes a create to whichever credential manager the user has defaulted, and the wallet
decides afterwards whether the answer is usable. There is **no API to force a specific provider**
(it is a deliberate WebAuthn anti-discrimination stance) — the wallet can only **steer +
detect-and-fail-closed**.

| Provider                                             | Status                   | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ---------------------------------------------------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **iCloud Keychain**                                  | ✅ Supported             | The default Apple path. Returns the same pair on both routes. A phone-made and a QR-made account are different accounts (`K²(C)` vs `K(C)`); each opens on both routes. Reading the synced copy of an iPhone-made passkey on macOS 26.0–26.3 or macOS 15 before 15.7.5 is subject to the Apple sync bug (Layer 2), and 26.4.0 is unmeasured; a sign-in read there is verified before commit. A laptop creates its own new passkey there from macOS 15 ([Laptop creation](#laptop-creation)), which the bug does not reach.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| **Google Password Manager**                          | ✅ Supported             | With an iPhone, the account's value is `G(K²(C))` on both routes: `second` in the phone's browser, `first` over QR. **Desktop availability is doubly-gated** (the Google sync-passphrase + iOS→desktop propagation lag), which on the web only touches a sign-in on this computer: a copy that has not arrived answers nothing, and the user picks the phone instead. An Android-made passkey read back the same on a Windows PC's own copy and over QR in one run (2026-10-09); over QR an Android phone returns its own pair, so a phone-made account is found in `second`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| **1Password**                                        | ✅ Supported             | The account's value is `H(K(C))` on both routes: `second` in the phone's browser, `first` over QR. On a computer its browser extension returns **PRF**: a laptop sign-in through it opened a phone-made account on staging (2026-09-18, 2026-10-12), and a Mac extension, an Android app and an iPhone app returned the same pair for one passkey (2026-10-12). Its Windows app, answering in the Windows passkey window, returns **no PRF** (2026-10-10). On a Mac the macOS passkey sheet with 1Password as its provider returned PRF on a wallet sign-in (2026-10-07) and, in Safari 26.4, a creation with both slots that the same Mac read back (2026-10-13); the Safari extension's creation read the same on an Android phone and an iPhone the same day. In Firefox 153 (2026-10-15, production's related origin) the sheet made a passkey with both slots that the same Mac read back and an iPhone's 1Password read over QR. The Safari sheet's phone read is a release gate; Chromium reaching the sheet is unmeasured. The Mac-browser reads without PRF recorded in 2026-06 and on 2026-10-08 were a harness misread. A laptop sign-in lets either surface answer for a synced passkey, and an answer without PRF still gets the no-PRF refusal. |
| **Samsung Pass**                                     | ✅ Phone, any browser    | Admitted as the first passkey on an Android phone in any browser, binding `second`. Measured in Google Chrome; Samsung Internet, Edge, Brave, Firefox and other Android browsers reach the same Samsung Pass and are admitted on the same terms without a run of their own. Over QR it failed for a tester in Safari and in Chrome (see [Real-device results](#real-device-results)), so a laptop that sees its id refuses it right after creation, with a line saying to sign up on the phone, and a wallet made on the phone may not open on a laptop. Creation returns no PRF and the read after it does (Chrome 155, Android 17, a Galaxy SM-F971B, 2026-10-22). It syncs and reports backup-eligible, so the backup gate applies unchanged. A read on a second Galaxy device after sync is unmeasured. Also admitted as a backup passkey on Android — see [Backup passkeys](#backup-passkeys).                                                                                                                                                                                                                                                                                                                                                           |
| **FIDO2 security keys (YubiKey 5)**                  | ✅ Signup verified       | Recognized by transports, admitted by the YubiKey 5 AAGUID set, exempt from the backup gate, binds `first`. Signup verified on the web 2026-09-19 with a YubiKey 5 NFC from a laptop and from a phone's Chrome — see [below](#security-keys-yubikey).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| **FIDO2 security keys (Trezor)**                     | 🧪 Measured              | Measured on the key probe from Mac Chrome 155 on 2026-10-21, not signed up in the wallet yet. The Trezor answers as another device with **no transports**, an all-zero attested AAGUID, BE false and PRF on the chained assertion; that shape is admitted as a key. Safe 3, Safe 5, Safe 7 and Model T on universal firmware should behave the same; the Model One and Bitcoin-only firmware make no passkey. Every FIDO2 Trezor reports one id, `d6d0bdc3-62ee-c4db-de8d-7a656e4a4487` (trezor-firmware's `_AAGUID` in `core/src/apps/webauthn/fido2.py`), which Chromium zeros and Firefox 153 or later should report; it is in the key set, named "Trezor" and counted as `trezor`. Firefox with a Trezor, PRF included, is unmeasured — see [below](#security-keys-yubikey).                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| **FIDO2 security keys (Ledger)**                     | 🧪 Admitted, unstored    | Ledger's Security Key app stores no passkey: it rebuilds one from the credential id, so a laptop creation that names a security key only prefers a stored passkey instead of requiring one. Such a passkey answers only a sign-in that names its id (a typed tag), never "Show passkeys" or the reminder email's link, and returns no user handle. Chromium zeros its id; Firefox 153 or later reports it, and Ledger's six device ids are in the key set, counted as `ledger`. Nano S Plus in Firefox: refused before this fix (reported 2026-11-30). Firefox with a Ledger, PRF included, is unmeasured — see [below](#security-keys-yubikey).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| **Proton Pass**                                      | ✅ Every OS but iOS      | Admitted as the first passkey on every laptop row but Firefox's, through its browser extension alone: the sheet offers a Proton Pass option where the row names it and the page-start lock kept the extension's wrapper, and only that pick calls the wrapper ([Laptop creation](#laptop-creation)); a Proton answer to any other pick is refused. On an Android phone its app answers as the system's provider and is admitted; on an iPhone its app returns no PRF and the answer is refused right after creation, with copy naming the app; over QR it stays refused. Firefox prints the wrapper as a named native, so the lock keeps nothing there and the Firefox rows withdraw it. The passkey syncs, so its record's backup-eligible flag rates the account's protection as a synced passkey's, though it opens no wallet on an iPhone; binds `second`. Admitted as a backup passkey on every OS but iOS, after its browser extension in Chrome on a Mac and its Android app each gave the same PRF on a read naming the passkey as at creation (2026-10-22) — see [Backup passkeys](#backup-passkeys).                                                                                                                                                |
| **LastPass**                                         | ❌ Refused (fail-closed) | Reported not to produce a usable/reproducible PRF.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| **Bitwarden, Dashlane, NordPass**                    | ❌ Refused (fail-closed) | Software managers; unmeasured contextualization → fail closed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| **Windows Hello**                                    | ✅ Windows 11            | Admitted as the first passkey on Windows 11 in any browser, under This computer ([Laptop creation](#laptop-creation)), measured in Chrome; Windows 10 gives no key material, and Firefox, which cannot tell the two apart, refuses a Windows 10 answer after creation; on a row that admits it a Hello without TPM backing reports no id and is refused in its name, with the row's other managers as the retry. Device-bound, so exempt from the backup gate like a security key, and the sign-up's record rates the account's protection Poor until a backup passkey is added; binds `second`. Also a backup passkey candidate on Windows — see [Backup passkeys](#backup-passkeys).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| **Chrome-profile, Apple-managed (MDM), any unknown** | ❌ Refused (fail-closed) | Unmeasured → fail closed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |

The refusal names the provider when its id is known (the display-name table in
`@obsidion/passkey-web` is best-effort; an unrecognized id yields generic copy) and steers the user
to a supported one.

This table is the first passkey's. A backup passkey admits a wider set; see
[Backup passkeys](#backup-passkeys).

---

## Security keys (YubiKey)

A PRF-capable FIDO2 security key is, functionally, a **hardware wallet**: a €15–55 tamper-resistant
device that derives the wallet secret, survives Apple-ID / iCloud loss (it is device-bound, not
synced), and is OS/browser-portable (one authenticator implementation → no provider
contextualization zoo; the key uses the salt as the browser hashed it, so it lands in `first` like
every cross-device answer).

What's true about the security-key path on the web:

- **Verified on the web (2026-09-19):** a **YubiKey 5 NFC** signed up from a laptop and from a
  phone's Chrome (create → chained assertion). On a phone, insert the key, or hold it to NFC, only
  once the browser's security-key sheet is up: the phone's FIDO stack enumerates the key when the
  sheet opens, so a key already plugged in is never detected. Earlier, off the web, `prf-compat`
  tester `loud-ember` round-tripped a YubiKey 5 NFC on **iOS 26.4+**, matching on the once-hashed
  value.
- **Which hardware wallets:** the model tables, from Trezor's and Ledger's own documentation and
  firmware, are in `prf-compat`'s device catalog
  ([`docs/fido2-security-key-devices.md`](https://github.com/obsidionlabs/prf-compat-v2/blob/main/docs/fido2-security-key-devices.md),
  §8). Not every model is tested; a row says what the vendor documents and what the wallet's request
  needs.
- **Measured, not yet signed up (2026-10-21):** a **Trezor** on Mac Chrome 155 (macOS 26.4.1)
  answers as another device with no transports, an all-zero attested AAGUID, BE false and 32 bytes
  of PRF on the chained assertion (the `prf-compat` key probe). The wallet reads that shape as a key
  (below); a wallet sign-up with it is still owed. Safe 3, Safe 5, Safe 7 and Model T on universal
  firmware should behave the same. The Model One is U2F only and Bitcoin-only firmware leaves the
  passkey app out, so neither makes a passkey. Every FIDO2 Trezor reports the same id,
  `d6d0bdc3-62ee-c4db-de8d-7a656e4a4487`: trezor-firmware hard-codes it as `_AAGUID` in
  [`core/src/apps/webauthn/fido2.py`](https://github.com/trezor/trezor-firmware/blob/main/core/src/apps/webauthn/fido2.py),
  the first 16 bytes of SHA-256("TREZOR 2"). Chromium zeros it and Firefox 153 or later should
  report it, so it is in the key set, named "Trezor" and counted as `trezor`. Firefox with a Trezor,
  PRF included, is unmeasured, and so are its transports there: an empty list beside the reported id
  would still be classed a phone and refused. A Trezor stores its passkey whatever is asked, so
  nothing of the Ledger's unstored passkey below applies to it.
- **Ledger: admitted through an unstored passkey.** Ledger's Security Key app makes no resident
  (discoverable) passkey: Ledger's support page says so, and the app refuses a creation that demands
  one. A laptop creation that names a security key (every sign-up route but 1Password's, and the
  backup add) asks `residentKey: "preferred"` instead, so the app makes a passkey it rebuilds from
  the credential id and the device's 24 words; a YubiKey, a Trezor, a phone and a password manager
  store theirs whatever is asked, and the creation result's `discoverable` (`credProps.rk`) says
  which happened. A Nano X on Mac Chrome 155 (macOS 26.5.1, 2026-10-21) made such a passkey on the
  key probe and gave 32 bytes of PRF on the chained assertion and the same PRF on a read that named
  it; a read that named none failed. What follows from a passkey the device does not store: only a
  sign-in that names its id reaches it (a typed tag; the sign-in collects every installed key's id,
  a backup's from the on-chain entry), "Show passkeys" and the reminder email's claim link never
  find it, the account name in the user handle does not come back on a new browser, and forgetting
  or renaming it from the page is a no-op the device ignores. Phones keep `"required"`: a Ledger is
  admitted from a laptop only. Chromium zeros a Ledger's id; Firefox 153 or later reports it, and
  the key set holds the six ids FIDO MDS lists for Ledger's devices (Nano X, Nano S, Nano S Plus,
  Flex, Stax, Nano Gen5), so a reported Ledger is admitted, named for its model and counted as
  `ledger`. Nano S Plus in Firefox: refused before this fix (reported 2026-11-30). A Ledger's PRF in
  Firefox is unmeasured. Resident passkeys, if Ledger ships them, sit in app storage that an app or
  OS update wipes, so the unstored passkey is also the durable one.
- **Two gestures at create.** CTAP2 `hmac-secret` (FIDO 2.1) only evaluates PRF on _assertion_ — at
  create it just provisions the secret. So a security-key signup is **create → immediate chained
  assertion** (touch + PIN twice), not one tap. (Only YubiKey fw 5.8's `hmac-secret-mc` returns PRF
  at create.) The creation driver chains the assertion whenever the create response left the bound
  slot or the backup flag unreadable, and holds both responses to the same route.
- **UV must stay `required`.** `hmac-secret` keeps two secrets keyed on whether the assertion did
  user verification — same key + different UV ⇒ different PRF. Every ceremony pins
  `userVerification: "required"`; never relax it.
- **The class comes from the transports, then the AAGUID.** A cross-device answer listing only
  physical transports is a key. An empty list beside an id attested as all zeros is also a key — the
  shape Chrome reported for a Trezor, a heuristic bounded by the browsers measured — while an empty
  list beside a reported id stays a phone. The YubiKey 5, Trezor and Ledger AAGUID set is then a
  best-effort **device-acceptance** gate (a manager id on a key, or a key id on a phone passkey, is
  refused), not the fund-safety oracle. Chromium zeros every roaming key's id, so an absent id
  passes; Firefox 153 or later reports the key's own id, which must then be in the set.
- **A key that answers with no PRF** gets its own refusal (`passkey.securityKeyNoPrf`) rather than
  the "pick another provider" copy. Known causes: an iPhone below iOS 26.4 as the browser, a YubiKey
  Bio, an Android below the Play Services floor. None is detectable before the credential is
  written.
- **The key IS the credential — single source of truth, by design.** No sync, no backup, no escrow.
  Lose the key, lose the funds — _intended_ (the deliberate hardware-wallet model; the counterpart
  to the platform path, where the manager's sync **is** the backup). The laptop sign-up sheet says
  so on every option that can reach a key: the security key and, where the browser ignores hints
  (Safari, Firefox, and every browser on Windows), the merged "phone or a security key" option,
  including where the key is the only option because the browser reaches no phone. Each carries an
  "About security keys" line whose tip, opened on a press, says before the ceremony that the key
  keeps the only copy, that there is no account recovery, that a backup passkey can be added in
  Settings once signed in, and that YubiKey 5 series keys are the supported ones. Where the build
  offers no backup passkey (`VITE_BACKUP_PASSKEY_SETTINGS` off), the tip says a second key can't be
  added as a backup. This computer, 1Password and the phone, and a phone's own sign-up button, carry
  no loss warning: a laptop that picks a key inside the browser's prompt under one of those options,
  and a phone that picks one in its browser's sheet, are not warned before the ceremony.

---

## Backup passkeys

An account can hold a backup passkey beside its first one. The backup's PRF opens an envelope that
holds the master key; it never derives the master key itself. So it only has to give the same PRF
back when the same manager reads it again, and that changes which rules apply (`backupAdmission.ts`,
`runBackupPasskeyCreation` in `drivers.ts`).

- **What does not apply.** The backup gate, the route rules and the slot rule above. A device-bound
  passkey and a laptop's own passkey are fine: the envelope records the slot the backup used, and
  the same manager evaluates the same salt again. The slot is the route's preferred one when it
  holds a value, else the other; a one-salt provider is fine.
- **What does.** A PRF on this device, from a response whose user-verified flag is set.
  `hmac-secret` keeps a separate secret for reads without user verification, so a value read without
  it would not come back on a verified read. A creation that returns a PRF must carry the flag
  itself, with no second prompt. Only a creation with no PRF chains one assertion, held to the
  credential just made; that assertion's PRF and flag decide.
- **Who is admitted.** The first passkey's managers (iCloud Keychain, Google Password Manager,
  1Password) and any security key whose id names no manager, a wider set than the first passkey's
  YubiKey 5 ids. An absent or all-zero id passes, as for the first passkey. Windows Hello, Proton
  Pass and Samsung Pass are candidates in `BACKUP_CANDIDATES`, each with the OS families its
  measurement covers (Windows Hello: Windows; Proton Pass: every OS but iOS; Samsung Pass: Android)
  and a `measured` flag. A candidate passes only when its flag is set, the answer came from this
  device's own manager (`platform`), and the requesting browser reports one of those OS families.
  The measurement is the wallet's backup request made and read back on `prf-compat`'s `/backup` page
  (related origins are not part of it); when it passes, setting the flag is a one-line change.
  **Proton Pass is measured on macOS and Android and admitted on every OS but iOS** (2026-10-22):
  its browser extension in Chrome 155 on macOS 26.4.1, and its Android app in Chrome 155 on Android
  16 (Pixel 7 Pro), each returned 32 bytes in both slots at creation, user-verified and
  backup-eligible, and a read naming the passkey returned the same pair. Its iOS app (iOS 27.0.1,
  Chrome) made the passkey but returned no PRF at creation or on the read after it, so iOS is left
  out: Proton's answer there is refused right after creation, with no second prompt. The extension
  on Windows and Linux is unmeasured. **Samsung Pass is measured on Android** (2026-10-22): in
  Chrome 155 on Android 17 (a Galaxy SM-F971B) it made the passkey user-verified and backup-eligible
  with no PRF at creation, the chained assertion returned 32 bytes in both slots, and a read naming
  the passkey returned the same pair. Samsung Internet is unmeasured. **Windows Hello is measured on
  Windows** (2026-10-23): in Chrome 155 on Windows 11 its hardware authenticator made the passkey
  user-verified and device-bound, returned 32 bytes at creation with no second prompt, and a read
  naming the passkey and a discoverable read each returned the same value. Other browsers on Windows
  are unmeasured.
- **Steering.** The Passkeys sheet asks where the backup passkey will live, and the add's request
  follows the pick (`BackupAddChoice`). Every pick asks for no attachment, since asking for this
  device would hide security keys in browsers that ignore hints. "This computer" names
  `client-device` and `security-key`; 1Password names `client-device` alone, so its extension
  answers; Proton Pass names the same and lets the wrapper the page-start lock kept aside answer it
  (`extensionAllowed`), which no other request does; the phone names `hybrid` and `security-key`,
  merged with the key where the browser ignores hints; a security key names `security-key`. On a
  laptop the follow-up read, when creation returned no PRF, names the hints the creation sent; a key
  that answered is asked again as a key, with its transports; a phone's browser names none. The
  sheet lists 1Password when its extension answers the page's `create`, Proton Pass when the lock
  kept its wrapper, and the phone when the browser can reach one. Another device comes first: it
  opens on the phone (merged with the key where the browser ignores hints), else on the security
  key, and lists the managers it detected and this computer after them. With a security key named,
  1Password's extension stands aside, so on Windows a 1Password backup made on this computer from
  any pick but its own comes from its Windows app, which returns no PRF
  ([Known PRF issues](#known-prf-issues) #3), and is refused as `no-prf`. A phone's answer over QR
  is admitted when it passes the rest; a candidate's never is, so the phone card (this computer's
  card where no phone is reached) links to the help page's list of the passkeys that work.
- **Proton Pass and the page-start lock.** On Chromium the page-start lock restores the browser's
  own `create` and `get` over Proton Pass's extension wrappers and keeps both aside
  (`keptPasskeyApiFor`), told by the message names their source carries (`PASSKEY_CREATE`,
  `PASSKEY_GET`). The sign-up's and the backup add's creation on their Proton Pass pick
  (`extensionAllowed`), the follow-up read of any pick naming this computer, and every sign-in,
  unlock and signature that names this computer, call the kept wrapper instead of the browser's own
  method, so Proton's extension answers them; the other picks' creations and a request steered to
  the phone never do. The wrapper hands the request to the browser's own prompt when it holds no
  matching passkey, has no session or is dismissed; the sign-up sheet and the Passkeys sheet offer
  Proton Pass only while the wrapper is kept. Its prompt mounts in the topmost open sheet, which
  drops to non-modal while the request is out, as for 1Password. A kept call carries the ceremony's
  default deadline, since the extension's bridge can hold a request without end, and its request and
  answer, PRF output included, cross the extension's page messages, which any page script or other
  extension could read. The marker proves no vendor: any configurable function assigned over the
  method before the lock whose source carries it is kept, which is the trust the page already places
  in whatever runs before it. Firefox prints Proton's wrapper as a named native, so nothing is kept
  there and the browser's own prompt answers; `/backup` runs no lock. On Android the app answers as
  the system's passkey provider, which the lock does not touch.
- **Same manager.** A backup in the first passkey's manager is allowed: every user handle ends in 16
  random bytes, so it can never replace the first passkey. `sameBackupManager` tells a screen when
  the two share a manager, for its copy. It is never true for a security key, since two keys of one
  model share an id.
- **Refusals.** Each is a `passkey.backupRefused` error whose data names a `kind`: `provider`,
  `no-prf`, `key-no-prf`, `unverified` or `other-credential`. The credential is forgotten and the
  error marked written, as for the first passkey. Unlike the first passkey, a backup the browser
  saved but the ceremony could not read is forgotten too: the ceremony hands the driver its id
  through `onWritten`. `provider` and `no-prf` name the manager that answered, and two cases have
  copy of their own. Proton Pass refused on iOS says its iPhone app can't make a backup passkey and
  points at iCloud Keychain and 1Password. Windows Hello with no PRF: by reports, not Microsoft's
  documentation, it returns key material only on Windows 11 24H2 or 25H2 with the February 2026
  update (KB5077181, builds 26100.7840 and 26200.7840) or later, and often only on the read after
  creation. Where Client Hints say Windows 10 (`windowsReleaseFromHints`: Windows' `platformVersion`
  is 13 or more on Windows 11) the copy says Windows Hello can't make one there; otherwise, Firefox
  included, whose user-agent string says "Windows NT 10.0" on both, it says to update Windows. Both
  name the other managers, and say where to remove a passkey the manager kept, since a refused
  creation leaves one. The picker says the Windows 10 verdict before the prompt too: where Client
  Hints say Windows 10 while Windows Hello is a measured candidate, `windowsHelloBackupWarning`
  gives this computer's option one more line, and the add's button stays busy until the hints read
  settles (a one-second wait at most, after which the user-agent string's claims stand alone and no
  line shows).
- **Account protection.** No Home card, banner or badge asks for a backup. Settings' Passkeys row
  and the Passkeys sheet show the account's protection instead: Poor for one device-bound passkey
  (backup-eligible flag unset: a security key or Windows Hello), Good for one synced passkey,
  Excellent for two or more (`protectionLevel` in wallet-features). The sheet counts the keys it
  reads off the chain; the row counts the keys the session passkey's record in the identity map
  names, and two once the chain lists a second key, which it reads each time Settings opens
  (`useProtection`, `selectSecondKey`, `recordProtection`). Until that read lands, or when it fails,
  the row shows no level. The flag on the record is the creation driver's reading at sign-up, else
  the first prompt this browser sees for the passkey; a record from before the flag was kept counts
  as device-bound by the creation's security-key verdict until a prompt records it. The row names a
  synced passkey's manager where the record has one ("Synced in iCloud Keychain · Protection:
  Good"). The sheet's card opens expanded; with the add's build flag on, a one-key account's sheet
  has the add's button under its key list, with the add's time and fee under it. Home shows no card
  for a saved add or for funds left at the earlier address: Settings' Passkeys row marks the add,
  below, and Settings' Account history holds the earlier address's move.
- **Staying in and coming back.** Every Cancel of a saved attempt asks first (`LeaveSheet`). While
  the saved add is on its tracker, waiting at Approve or Pay, on the network, or on the last
  approval (`selectAddBadge`, which reads the step through the sheet's own screen), a click outside
  the Passkeys sheet does nothing (`selectSheetClose`). Its X and Escape ask first too, unless the
  step offers Close (`offersClose`): the network's wait, and step 4 while it works with no approval
  to come, say closing is safe, so X and Escape close at once there, as Close does. Home shows no
  card for it. Settings' Passkeys row reads "Finish setup" while the add is on its tracker, and
  "Pending" for any other saved add but a finished one the user left (`selectAddBadge`). The row
  opens the Passkeys sheet, which picks the record's own step.
- **One approval for the pay and the move.** The add's tracker has four rows: save the backup,
  approve it and pay ("Move your money to your new account"), wait for the network, then move the
  funds. The pay's one prompt also authorizes the move. Before the burn is sent, the fund step plans
  every send that empties the one-key account over the balances the pay leaves
  (`planPreauthorizedMoves` in front-core): the open paylinks' refunds first, then Main Account's
  and each Savings holding's balance cut into chunks as the move cuts them, the refunds counted into
  Main. Each send gets a fresh authwit nonce, so its intent (caller the ClaimFPC, from the one-key
  account, to the two-key account, the exact amount) is fixed now (`sponsoredTransferIntent`,
  `sponsoredRefundIntent`). The burn's signature covers its own intent and the first three sends
  (`alsoAuthorize`; four intents per signature, the account's `INTENT_HASHES_LEN`), and each further
  four take one more prompt at the same step (`signIntents`), so paying asks `ceil((sends + 1) / 4)`
  times (`payApprovals`). A closed further prompt leaves its sends and the rest to ask later, so
  only a plan whose every send rides a signature is saved `complete`, and only that one says the
  approving is done. The record saves the intent lists, their signatures and each send's nonce and
  batch with the funding's hash (`preauth`), before the node takes the burn. After the re-root each
  covered send goes through `ClaimFPC.sponsor` with no prompt (`preauthorizedBatch`): the batch's
  signature rides only until a transaction wrote its intents note (the pay for the first batch, a
  batch's first landed send for a later one), after which the note alone authorizes it, and the
  token's authwit nullifier spends each intent once. Step 4 then says the move is automatic and
  offers Close. Anything not covered falls back to the prompted Finish: funds that arrived after
  paying (cut into chunks after the covered ones), a send whose live intent differs from the saved
  one (another FPC, a different amount the live balance cannot carry), an exhausted sponsorship
  allowance (the move waits, as before), and a pay whose moves could not be planned (none are
  covered). A covered send that fails has one of three outcomes (`moveSendFailure` in
  wallet-features): a refused cover, an intent already used included (`backupPasskey.coverSpent`),
  drops the cover, and its chunk asks from then on; an envelope the node turned away
  (`backupPasskey.envelopeRefused`) leaves the cover unrefused, and its chunk is cut again with the
  rest of the run over the live balance; any other failure keeps the cover, and the send goes out
  with it again on the next step. A Savings move is a share-token transfer on the same Oxide token
  contract and is covered like Main's.
- **Catch-up.** A browser signed in before a backup was added elsewhere holds a one-key record the
  chain has moved past: its cached key reopens the old account, and a page left open through the add
  keeps running it while the other device moves the balance away. A session checks once its first
  balance is in, then every minute while the page is shown, every five while it is hidden, and at
  once when it is shown again (`movedAccountCatchUp`); hiding never aborts a check, and the
  deployment's catalog is read once per wallet, so a later check reads only the tag's record and the
  account's keys. When the tag's user record names another address and the L1 account lists exactly
  the record's key plus one, the wallet derives under the two keys, commits, rewrites the record and
  the snapshot to the two-key account under the new session, moves the identity row, and reloads the
  page into it; Home then says once that the wallet moved (`MovedAccountLine`). A run that fails
  past its commit leaves the session on the two-key account; the next run finds it there and
  finishes the record, the snapshot and the identity row, each where it still names the one before,
  with no second commit. A sign-in from the cached key, or pinned to a remembered account row on
  `/enter`, runs the same check where it would otherwise refuse the account (`movedAccount`); a
  typed tag reads the chain's keys before deriving and needs none. A failed read leaves the old
  account open until the task's next try or the next load. A record whose key the chain does not
  list is a mismatch, not a move. A backup add saved on this device, loaded or still loading, holds
  the check off: that device switches itself.
- **Telemetry.** One `backup_passkey_add` per add attempt and one `backup_passkey_sign_in` per
  sign-in with a backup passkey, plus the backup funnel's events, from the card to the account
  protected and the funds at its earlier address;
  [dashboards.md](../analytics/dashboards.md#7b-backup-passkeys) lists them, their props and the
  Backup passkey dashboard.

---

## Missing PRF and the orphan-passkey gotcha

PRF support can only be known by **attempting creation** — so by the time you learn a provider lacks
(usable) PRF, the passkey **already exists** in the user's authenticator, and WebAuthn has **no
client-side delete** (only the best-effort `signalUnknownCredential` hint a few authenticators act
on).

- **Floors.** A laptop browser below the desktop floor (Safari before 26, Firefox before 139 on
  macOS) cannot create a wallet passkey on a phone and is refused before any creation ceremony.
  Safari 18 (measured on 18.6, 2026-09-23/24) returns no PRF from a creation over QR; a follow-up
  assertion over QR returns it but is labelled `platform`, which an answer from this Mac's synced
  copy also carries, so nothing at creation could rule that copy out. Safari 26.4 returns both slots
  at creation, labelled `cross-platform`. A sign-in still runs, and the browser's prompt offers this
  computer's own copy or a security key. Safari below 26.4 and Firefox below 153 on a Mac keep phone
  creation; Safari 26.4 and later and Firefox 153 and later admit Apple Passwords and 1Password
  ([Laptop creation](#laptop-creation)). A phone browser that reports an iOS below 18.4 gets a
  warning, not a block: PRF is absent below iOS 18 and divergent over hybrid on 18.0–18.3, but the
  reported version is unreliable (Safari 26 freezes it), so the PRF-absent check and the anchors are
  the enforcement.
- **The wallet fails fast** if PRF is absent on a supported browser: it reads the bound slot right
  after create, chains one assertion when the slot or the backup flag is missing (some
  authenticators only return PRF on assertion, some evaluate one salt at creation), and refuses if
  the output is still missing. A value in the other slot only is refused as a one-salt provider, not
  accepted. A creation the Safari correction relabelled is never chained: it is refused at once
  (`passkey.creationIncomplete`, Route rules).
- Every policy refusal on the create path is an error code `@obsidion/passkey-web` raises
  (`passkey.providerUnsupported`, `passkey.noPrf`, `passkey.securityKeyNoPrf`, `passkey.singleSalt`,
  `passkey.deviceBound`, `passkey.phoneRequired`, `passkey.localPasskeyRequired`,
  `passkey.securityKeyRequired`, `passkey.creationIncomplete`), worded in wallet-features' error
  catalog; the wallet adds `passkey.phoneUnreachable` before the ceremony. An unsupported public-key
  algorithm from the ceremony wrapper is still a plain error.
- A refused create leaves an **orphan passkey** for the wallet's RP id in the user's manager. It is
  harmless, removable by the user (in their password manager, or with YubiKey Manager / a FIDO2 tool
  for a hardware key), and recoverable-from by simply retrying. The refusal copy says so. De-duping
  orphans on retry via `excludeCredentials` is a deferred follow-up.
- **The creation driver asks the authenticator to remove the orphan.** Any failure of
  `runPasskeyCreation` after the ceremony handed it a credential (a policy refusal, a follow-up
  prompt that closed or failed, the caller's own callback throwing, a caller that ended the attempt)
  calls `signalUnknownCredential` once, with the id that creation returned and no other. A failed
  creation returns nothing, so no account or recovery record names that credential. A credential the
  ceremony could not decode never reaches the driver, so nothing asks for its removal. The call
  shows no prompt and is best effort: Chrome and Edge act on it for Google Password Manager and
  leave extension managers to decide, Safari 26 acts on it, Firefox has no such call, and it reaches
  neither a phone that answered over QR nor a security key. It is never made on a sign-in (a "no
  wallet" answer can be the user's real passkey), nor for a failure after the driver returned: the
  campaign signs the passkey in before it reserves a name, so that passkey can already have an
  account.

---

## Recovery: verify-before-commit

Recovery re-derives the MSK from the passkey's PRF in a (possibly fresh) browser. Because an
assertion has no AAGUID, because the reading route need not be the creating route, and because
Layer-2 divergence can yield a _wrong_ PRF, recovery does **not** trust the re-derived value
blindly:

1. One PRF-reading assertion returns **both** slot candidates (`candidatesFrom`): each slot is
   judged on its own, a malformed slot is dropped and a valid sibling kept, and an answer with
   neither is a hard stop.
2. The passkey's **key set is settled** — from the record, the keys the by-tag read lists on the
   account, the key installed on a candidate's L1 account, or a second assertion
   ([above](#anchors-on-the-web)). The address depends on it, so this happens before any candidate
   is judged.
3. The wallet derives the **account address** for each candidate (the pure, side-effect-free
   `deriveAccountAddress(msk, passkeys)`, bound to the settled set). When this browser holds a
   record for the credential, the record's address is the anchor: the record's slot is tried first
   and the other slot on mismatch. A record the by-tag read's keys strictly contain is anchored on
   with the set it was written with; the chosen candidate then derives under the read's keys, and
   the entry rewrites the record once the session has switched, then saves the account's snapshot
   once it is built — a reload after the rewrite and before the snapshot finds a record and a
   snapshot that disagree, and the cache proof then asks for the passkey again. Without a record,
   both candidates are probed together against each anchor tier ([above](#anchors-on-the-web)); the
   route's slot, else `first`, only orders the result.
4. Only a candidate an anchor **names** is committed (the identity map written, the key cached). If
   neither is named — or no anchor can answer — recovery **fails closed** rather than bind a wrong
   key. This is the "store a verifier, self-test before trusting" pattern that PRF-as-solo-root
   demands.

A **backup passkey** has no PRF-derived candidate to judge: its PRF opens the envelope its L1
metadata carries ([below](#backup-passkey-envelope)), and the one MSK that comes out is verified the
same way — address derived with the set, identity resolved on L1 — before the record is written with
`isMskRoot: false` and the envelope beside it. An envelope that does not open is a hard stop;
nothing is cached.

For a third-party manager, which slot holds the account moves with the route (`second` on the phone,
`first` over QR), which is why the wallet never picks a slot at recovery from the route alone: both
candidates are derived and the anchor decides. Knowing the manager would save one address
derivation, not a prompt. The two candidates are siblings under one committed key, so their
addresses share a partial address and differ only by the MSK-derived public keys; the anchor
compares complete addresses, which tells them apart.

> Note: this section is about regenerating the _secret_ key from the passkey. The account contract
> keeps no signing-key state: the passkey set it accepts is committed into its address, and any
> member signs (see [`README.md` › The account contract](./README.md#the-account-contract)).

---

## Where the MSK lives at rest

The PRF output is the **source of truth**. The web wallet caches the derived MSK **in the clear** in
the booted rollup's wallet database (`wallet_<rollupVersion>`, SQLite on OPFS; `webwallet.msk`,
beside the session pointers). Logout removes the cache and the pointers from every rollup's
database. Older builds kept them in `localStorage`. A logout deletes what they left there, or fails
without finishing; each activation of a tab outside demo mode, once its databases are open, also
tries to. A copy can outlive a failed boot or a still-open older tab until the next logout or
activation. This is an accepted risk: re-deriving costs a ceremony — a Touch ID prompt on a laptop
that holds a working synced copy, a QR scan or a security key otherwise — and a refresh, a later
tab, or a pasted payment link would otherwise pay it each time. What bounds it:

- `commitSecret` writes the cache only with the passkey the session was entered with, in one
  transaction with the pointers; a commit without a passkey (the demo seed) caches nothing. A
  restore reads only saved values and stands down while a session write is in flight.
- Before a cached key is handed out, `WebAlphaAuthService` proves it: the cache names the session
  this tab is bound to, the credential has a breadcrumb with an address, the key re-derives the
  storage id, and, through a deriver and an account reader the wallet injects, the address derived
  with the record's key set equals both the breadcrumb's and the stored account's, whose passkey key
  and credential must also match the breadcrumb. A backup record is proved the same way and installs
  its own key as the session's signer. A cache that fails a check is removed (with the pointers,
  when it named the active session) and the service stays locked, so front-core never registers a
  key for a cross-wired blob; a check the wallet cannot run yet (the deriver or the account store
  threw) leaves the cache for the next read.
- Logout, the wizard's log-out, and a failed proof remove it. There is no browser-wide forget
  action, and no per-tab binding: `WebStorageAdapter` reads the active pointer on every operation,
  and nothing reloads a tab when the pointers move. What keeps a key out of another account's
  namespace is that only the active tab writes the session, that a commit moves the pointers and the
  key together or fails, and that the entry screen replaces the document as soon as recovery lands.
  It does this when the account changed while the screen was open, or when any commit on the page
  moved the session away from an active one or onto an account this browser already holds records
  for (`recordsStale`). On a signed-out page where no other account was active, a first sign-in into
  an account the browser never held continues in place. A tab-level binding with a pointer-change
  reload would be stronger; it is not implemented, and there is no verification case for it.
- Anyone with the browser profile reads it, and it also derives the L1 bootstrap key. There is no
  encryption and no biometric gate on the web (owner decision, 2026-09-04).

---

## Backup passkey envelope

A backup passkey opens the wallet on any device by decrypting the MSK, where the sign-up passkey
derives it from its PRF. The MSK is sealed under the backup passkey's PRF output and stored on chain
as that key's auth-key metadata on the account's L1 OxideAccount, so a fresh browser needs nothing
but the passkey and the tag.

Envelope v1, 62 bytes:

```
version(1) = 0x01 ‖ slot(1) ‖ nonce(12) ‖ ciphertext(32) ‖ tag(16)
```

The key is HKDF-SHA256 over the 32-byte PRF output with the info `zk.money/passkey-envelope/v1`; the
cipher is AES-256-GCM; the AAD is the L1 account (20 bytes) ‖ the credential id's bytes, so an
envelope opens only for the passkey and the account it was sealed for. The slot byte is the sealing
slot (`first` = `0x00`, `second` = `0x01`): the opener's first try, not its only one, since a
third-party manager hands the platform `second` output back as the cross-device `first`; every
output the assertion returned is tried. A sign-up passkey's PRF output is what its wallet's master
key is derived from (step 2 above), so a passkey is never both a sign-up key and a backup key: the
flow that adds a backup refuses a passkey that roots a registered account before anything is sealed.

On chain the envelope sits behind oxide's metadata prefix,
`0x01 ‖ keccak256("oxide.passkey.credential-id.v1" ‖ credential id)`, the layout oxide's own passkey
rotation writes, and the raw credential id follows the envelope:

```
0x01 ‖ keccak256(tag ‖ credential id) ‖ envelope(62) ‖ credential id
```

The appended id is what lets a sign-in by tag hold the prompt to every key, so a passkey the browser
cannot list — a Ledger's, which is never stored — still answers; the prefix alone would hide it
behind a hash. A reader takes the 62 bytes after the prefix as the envelope and the rest as the id
only when it is 16..1023 bytes and hashes to the prefix; otherwise the entry is read as a sign-up
key whose raw id happens to begin with `0x01` and is named by its whole metadata, since every backup
the wallet installs carries its id. The writer holds the id to 16..128 bytes
(`MAX_BACKUP_CREDENTIAL_ID_BYTES`), the longest id oxide's add-passkey tests run, so a longer id is
refused before anything is signed. The sign-up passkey keeps its raw credential id as metadata, so
the readers accept both: a key is classified by length and first byte only (`parseKeyMetadata`), the
ids a prompt names come from `candidateCredentialIds`, and the credential that answers is matched by
raw id first, then by hash (`answeringKey`). The sdk composes the bytes behind the prefix in one
place (`backupKeyPayload`), so the install, the intent check and the record verification agree.

The opener refuses with `passkey.envelopeUnopened`, its reason in `data.reason`: `version` for an
unknown layout, `decrypt` for a wrong key, account or credential, `unverified` for an assertion
without user verification. The wallet shows "This passkey can't open the wallet on this device. Use
another one.", keeps no record, and reports the attempt with the reason `backup_envelope` on the
passkey ceremony event and the failure code `backup_envelope_failed`.

**The ciphertext is public and permanent.** Anyone can read every envelope on the account, and
nothing removes one. Three things stay apart: removing a backup key from the L1 account (no removal
flow exists) stops it signing on L1 only, and its envelope still opens for whoever holds that
passkey; the L2 set is immutable, so a different set is a different account; and a compromised
backup's PRF opens every copy of its envelope for as long as the MSK stands, so revoking one means a
new MSK, which is a different account too.

**The copied prefix.** The prefix is defined by a private helper of
`oxide-client/src/add_passkey.ts`, a module the wallet cannot import at runtime: it pulls aztec.js,
foundation and oxide-lib into the browser bundle. The repo rule forbids copying oxide logic across a
boundary unless an upstream fix is impractical; the owner decided on 2026-10-21 that an oxide PR,
its review and a repin were off this change's path, and the copy — the tag string, one keccak and
one slice in [`passkeyEnvelope.ts`](../../packages/front-core/src/oxide/passkeyEnvelope.ts) — ships
under the exception. The drift test in
[`passkeyEnvelope.test.ts`](../../packages/front-core/test/oxide/passkeyEnvelope.test.ts) runs
oxide's own `passkeyMetadata` (from the `@oxide/oxide-client` devDependency) through the wallet's
reader and fails when the two diverge. The seam is asked for in
[aztec-labs-eng/oxide#1293](https://github.com/aztec-labs-eng/oxide/issues/1293): a viem-only
`oxide-lib/passkey_metadata.ts` subpath. ZKM-1565 tracks the removal: once oxide lands the subpath
and the pin moves past it, `passkeyEnvelope.ts` imports it and the copy and its drift test go.

**The gas table.** The same `oxide-client/src/add_passkey.ts` (`buildAddPasskeySipa`) sets the two
gas limits an add-passkey operation declares: 400 000 for verification (`USER_OP_VERIFICATION_GAS`
from `record_update.ts`), and for the execute call a padded `eth_estimateGas` of the account call on
the chain, which the builder refuses above `MAX_ADD_PASSKEY_CALL_GAS` from `add_passkey.ts`. The
call gas so follows the chain's gas pricing. The sdk's `isAddPasskeyGasLimits`
([`passkeyRotation.ts`](../../packages/sdk/src/services/passkeyRotation.ts)) accepts exactly that
verification gas and a call gas above zero and at most the cap; its offline verifier and
front-core's intent check
([`accountUserOp.ts`](../../packages/front-core/src/oxide/accountUserOp.ts)) both apply it, so the
wallet holds no copy of the numbers and signs no operation whose limits fall outside oxide's. The
root signature covers the gas word, so a saved record whose call gas changed fails verification.

**The rebuilt operation.** The intent the add-passkey SIPA sweeps carries the account change as
fields (the record, the name-portal recipient, the key and its metadata), not as calldata; the SIPA
assembles the user operation itself from those fields and its own metadata registry and name portal,
and the user-operation hash the root key signs is over that assembly. The wallet never takes the
hash from a stored record: it rebuilds the operation with oxide's `buildAddPasskeyUserOp` (exported
from `oxide-client/src/add_passkey.ts`) and hashes it under the EntryPoint's EIP-712 domain in
`rotationUserOpHash` ([`passkeyRotation.ts`](../../packages/sdk/src/services/passkeyRotation.ts)).
The parity case in
[`accountUserOp.test.ts`](../../packages/front-core/test/oxide/accountUserOp.test.ts) checks that
hash against the one oxide's SIPA builder returns, and the sdk sandbox suite sweeps a rotation
signed over it through the deployed contracts.

The SIPA checks nothing about the record before the operation runs: only the account nonce before
(`AddPasskeySIPA__NonceNotReached`) and the record after (`AddPasskeySIPA__RecordNotSet`). A record
the registration controller rewrites between the build and the sweep, the nonce unchanged, is
overwritten by the operation's own write; the wallet's `readRotationFundability` reports that
rewrite as a conflict before funding, but a sweep already funded runs.

---

## Open risks and caveats

- **The cached MSK is plain text in the wallet database.** Anyone with the browser profile, a
  same-origin script, or a malicious extension reads the key and its L1 bootstrap key. Accepted by
  the owner over a passkey-wrapped or WebCrypto-wrapped cache. Logout clears the cached key, and the
  restore proves the key against the stored account before use. Logout no longer forces a phone:
  whatever authenticates the OS session — Touch ID, the Mac password — re-derives the key from this
  computer's own passkey where it holds a working copy, as on any other passkey-protected site. This
  is a custody trade-off, not a UX one.
- **PRF is the solo root of recovery.** Lose every device/credential that can produce the bound PRF
  → lose the wallet. There is no escrow today; verify-before-commit catches a _wrong_ PRF but not a
  _lost_ one. There is no on-chain recovery entrypoint
  ([`README.md` › Credential loss](./README.md#credential-loss)).
- **Layer-2 cross-device divergence is outside our control** — an Apple sync bug, mitigated (not
  fixed) by verify-before-commit and by laptop creation binding only a Mac's own new Apple Passwords
  passkey, which the bug does not reach; a sign-in read is verified before commit. That rests on
  Mac-made passkeys reading right on the iPhone in every run and on a macOS update keeping their key
  (2 testers, with more as a release gate). Chrome on Linux is admitted for Google Password Manager
  with no measurement of its own.
- **The Safari correction trusts a user-agent window and self-reported evidence.** Inside 18.6–26 a
  creation binds `first` on the provider's word about its id, with the transports only ruling out a
  security key, and a sign-in reads this Mac's own copy and lets the anchors decide. A Safari that
  fixes the label inside the window, or a WebKit browser sending its string, is treated the same.
  The real-device gate above is what discharges it.
- **Layer-1 route dependence is handled by binding the slot to the reported route** and anchoring
  every read; a nameless account, which has no Registry record, has no chain anchor on a fresh
  browser and stays openable only where its record is, or through account-service's claim ledger
  while its tag claim is kept.
- **Both PRF slots are consumed by the MSK design.** Neither output is a spare, route-stable secret
  for another purpose; a second key that must be independent of the MSK needs its own salt pair, its
  own ceremony, and its own anchor.
- **Some providers may return no PRF at all** (1Password's Windows app, answering in the Windows
  passkey window, returns none, while its browser extension returns it for the same passkey; Apple
  Passwords below macOS 15). The wallet must treat absence as a hard stop and steer to another
  provider, never as a value to derive from.
- **Provider fail-closed is a UX cliff** for non-supported defaults — softened (not removed) by the
  refusal copy, which names the provider where the id is known and steers to a supported one.
- **The AAGUID is a self-reported hint** under `attestation: "none"`, absent on assertions and
  withheld by some browsers — adequate as steering, not a cryptographic control;
  `attestation: "direct"` (x5c chain) is the lever if it ever needs to be one.
- **Security-key evidence is thin** — one YubiKey 5 NFC signed up on the web, a Trezor and a Ledger
  measured by the key probe but not yet signed up — see the security-keys section.

---

## Code map

| Concern                                                                                         | File                                                                                                                                                                                                                                                                                                                                 |
| ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Salt label and bytes, accepted-provider AAGUIDs, RP name, `PrfSlot` type                        | [`core/constants`](../../packages/core/src/constants/index.ts) (salt pinned by core's test), [`core/types`](../../packages/core/src/types/index.ts)                                                                                                                                                                                  |
| `K(x)` contextualize, both salts                                                                | [`passkey-web/src/derivation.ts`](../../packages/passkey-web/src/derivation.ts); pinned to sdk's contextualization in [`sdk mskPrf.ts`](../../packages/sdk/src/obsidion/alpha/auth/mskPrf.ts) by [`mskPrfParity.json`](../../test/fixtures/mskPrfParity.json)                                                                        |
| Route → slot, route rules, security-key class, transports and hints                             | [`passkey-web/src/rules/slotRule.ts`](../../packages/passkey-web/src/rules/slotRule.ts)                                                                                                                                                                                                                                              |
| Laptop creation: which laptops may create on their own manager, with which, and the withdrawals | [`passkey-web/src/rules/laptopCreation.ts`](../../packages/passkey-web/src/rules/laptopCreation.ts)                                                                                                                                                                                                                                  |
| Backup passkeys: admitted providers, candidates, slot, same-manager, telemetry facts            | [`passkey-web/src/rules/backupAdmission.ts`](../../packages/passkey-web/src/rules/backupAdmission.ts); events in [`backupPasskeyTelemetry.ts`](../../packages/web-wallet/src/lib/backupPasskeyTelemetry.ts)                                                                                                                          |
| Backup / PRF gates, both-slot candidates, preferred slot                                        | [`passkey-web/src/rules/evidence.ts`](../../packages/passkey-web/src/rules/evidence.ts)                                                                                                                                                                                                                                              |
| Provider allowlist, display names, refusal kind                                                 | [`passkey-web/src/rules/passkeyProviders.ts`](../../packages/passkey-web/src/rules/passkeyProviders.ts)                                                                                                                                                                                                                              |
| Creation, backup creation and sign-in sequences (chained assertion, key cleanup)                | [`passkey-web/src/drivers.ts`](../../packages/passkey-web/src/drivers.ts)                                                                                                                                                                                                                                                            |
| Device posture, desktop floors, phone-reach probe, typed refusals and copy                      | [`devicePosture.ts`](../../packages/passkey-web/src/browser/devicePosture.ts), [`passkeyCapabilities.ts`](../../packages/passkey-web/src/browser/passkeyCapabilities.ts), [`passkeyErrors.ts`](../../packages/passkey-web/src/refusals/passkeyErrors.ts), [`refusalCopy.ts`](../../packages/passkey-web/src/refusals/refusalCopy.ts) |
| WebAuthn wrapper (both salts, attachment, hints, transports)                                    | [`passkey-web/src/ceremony/passkeyCeremony.ts`](../../packages/passkey-web/src/ceremony/passkeyCeremony.ts)                                                                                                                                                                                                                          |
| Wallet: anchors, identity map, plain-text MSK cache, proved restore                             | [`WebAlphaAuthService.ts`](../../packages/web-wallet/src/platform/auth/WebAlphaAuthService.ts), [`WebPasskeyIdentityMap.ts`](../../packages/web-wallet/src/platform/auth/WebPasskeyIdentityMap.ts), [`activeStorage.ts`](../../packages/web-wallet/src/platform/storage/activeStorage.ts)                                            |
| Verify-before-commit selection over two candidates                                              | [`selectRecoveredMsk.ts`](../../packages/front-core/src/core/services/selectRecoveredMsk.ts)                                                                                                                                                                                                                                         |
| Backup passkey envelope (seal, open, metadata readers); the account's keys by tag               | [`passkeyEnvelope.ts`](../../packages/front-core/src/oxide/passkeyEnvelope.ts), [`passkeyCredentialByTag.ts`](../../packages/front-core/src/oxide/passkeyCredentialByTag.ts)                                                                                                                                                         |
| `AlphaAuthService` contract, pure `deriveAccountAddress(msk, [key])`                            | [`AlphaAuthService.ts`](../../packages/sdk/src/obsidion/alpha/auth/AlphaAuthService.ts), [`ObsidionWallet.ts`](../../packages/sdk/src/obsidion/ObsidionWallet.ts)                                                                                                                                                                    |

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
  - `docs/fido2-security-key-devices.md` — YubiKey proof, the iOS 26.4 floor, the device catalog;
    the Trezor and Ledger model tables are in `prf-compat-v2`'s copy (§8).
  - `docs/obsidion-wallet-prf-remediation.md` — the dual-salt + slot-pick remediation brief this
    implements.
- **`prf-compat-v2` study**
  ([github.com/obsidionlabs/prf-compat-v2](https://github.com/obsidionlabs/prf-compat-v2)) — the
  route × provider contextualization table, the macOS 15.x bad band, and the no-PRF class.
- **Apple Developer Forums:** [thread 764730](https://developer.apple.com/forums/thread/764730) (iOS
  18.0–18.3 hybrid responder divergence) and
  [thread 774112](https://developer.apple.com/forums/thread/774112) (Safari-initiated side, fixed
  macOS 15.4).
- **Account model:** [`README.md`](./README.md) (contract, signing key, security model).
- **Spec:** [WebAuthn L3 §10.1.4 (PRF)](https://www.w3.org/TR/webauthn-3/), CTAP2 v2.1 §12.5
  (`hmac-secret`).

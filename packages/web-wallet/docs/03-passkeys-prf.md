---
title: Passkeys, PRF, and address parity between iOS and browser
---

# Passkeys, PRF, and address parity between iOS and browser

**Derisking question:** how does the iOS app use WebAuthn/passkeys to derive accounts, and can the
browser (via the WebAuthn PRF extension) derive the *same* addresses so users migrate freely via
passkey sync?

**Answer: yes, and the mobile app was built for this.** The MSK (Aztec master secret) is already
derived from the passkey's PRF output using the dual-salt scheme validated in the
[prf-compat harness](https://github.com/obsidionlabs/prf-compat), and the address is a pure
function of the MSK + account artifact. A browser that evaluates PRF with the same salt gets the
same address. The signing key never enters the address, so the same synced passkey signs on both
surfaces with no on-chain change.

## 1. Two independent key systems (do not conflate)

| Axis | Key | Role | Enters the address? |
| --- | --- | --- | --- |
| Secrets | **MSK** (`Fr`) = reduced PRF output | Viewing/nullifying keys, recovery, encrypted-storage key | **Yes** — sole determinant (with artifact + salt) |
| Authorization | **Passkey P-256** (ES256) | Signs each tx as a real WebAuthn assertion, verified in-circuit (`std::ecdsa_secp256r1::verify_signature`) | No — enabled on-chain at first tx (`entrypoint_setup`) |

Authoritative internal docs: `docs/account/secret-key.md` (PRF→MSK) and `docs/account/README.md`
(address/contract model). Note both still contain stale `obsidion.xyz` RP references — the live RP
is `auth.zk.money`.

## 2. The exact derivation chain (mobile, with refs)

1. **Ceremony** — `PasskeyAPIMobile.createNewWebauthnCredential`
   (`packages/mobile/wallet-mobile/src/platform/passkey/PasskeyAPIMobile.ts:255-281`):
   `rp.id = "auth.zk.money"` (`src/platform/passkey/rp.ts:5`), `user.id` = 32 random bytes
   (carries **no** secret), `pubKeyCredParams` ES256+RS256, `userVerification: "required"`
   (load-bearing — hmac-secret keys on UV), `residentKey: "required"`, `attestation: "none"`.
2. **PRF salts (dual-salt)** — `src/platform/passkey/mskPrf.ts`:
   - Label `MSK_PRF_SALT_LABEL = "obsidion.wallet.msk.prf.salt.v1"` (`:10`).
   - Canonical salt `C = SHA-256(label)` frozen as a literal:
     `MSK_PRF_SALT = a8e51261f6a147fd70b4506ac31275c61255aa4054b8fb72c169a180242fbbc6` (`:44-46`).
   - Sends `eval.first = C`, `eval.second = K(C)` where
     `K(x) = SHA-256("WebAuthn PRF" ‖ 0x00 ‖ x)` (`contextualize`, `:66-82`). iOS native does not
     contextualize; providers differ on doing it internally — hence both.
3. **Slot pick, fail-closed** — `pickPrfSlot` (`mskPrf.ts:155-167`) by create-time AAGUID:
   iCloud / 1Password / YubiKey-5 family → `first`; Google Password Manager → `second`;
   **unknown AAGUID → throw** (wallet creation refused). The chosen slot is persisted in the
   synced identity map because assertions carry no AAGUID.
4. **MSK** — `deriveMskFromPrfOutput` (`mskPrf.ts:58-63`): require exactly 32 bytes, then
   `MSK = Fr.fromBufferReduce(prfOutput)`.
5. **Address** — `ObsidionAccountContractManager`
   (`packages/sdk/src/obsidion/alpha/account/ObsidionAccountContractManager.ts:112-131`):
   `getContractInstanceFromInstantiationParams(artifact, { salt: Fr(1n),
   publicKeys: (await deriveKeys(MSK)).publicKeys })` →
   `CompleteAddress.fromSecretKeyAndInstance(MSK, instance)`. **No constructor args** (initHash 0,
   deployer 0). Artifact = `ObsidionAccountAlpha`
   (`packages/contracts/src/artifacts/target/alpha_account/…-ObsidionAccountAlpha.json`).
   Pure-function form for verification: `ObsidionWallet.deriveAccountAddress`
   (`packages/sdk/src/obsidion/ObsidionWallet.ts:520-528`).
6. **First tx** installs the passkey pubkey on-chain: `entrypoint_setup(pub_key_x, pub_key_y)`
   (`packages/contracts/contracts/alpha/alpha_account/src/main.nr:82-97`).
7. **Storage** — MSK in the iOS Keychain (device-local, biometry-or-passcode-gated, explicitly NOT
   synchronizable — cross-device continuity is *re-derivation via PRF*, not key sync). The synced
   breadcrumb is `PasskeyIdentityMapStore` (iCloud Keychain):
   `credentialId → {l2Address, pubkey, prfSlot, prfAaguid, rpId, …}`.

## 3. Browser replication checklist

The browser reproduces the same address iff it reproduces the same MSK. Because browsers *always*
apply the `K` contextualization client-side before the authenticator sees the salt, the browser
produces `X = HMAC(CredRandom, K(sent-salt))`:

1. `rpId = "auth.zk.money"` explicitly (never `window.location.hostname`). Origin decided:
   `wallet.zk.money`; the `auth-web` related-origins + AASA updates are a filed ops ask
   ([roadmap U9](./07-implementation-plan.md#3-genuine-unknowns-flagged-resolve-dont-assume)) —
   ~24h CDN lag, land early.
2. The browser ceremony is the same for every provider: send `eval.first = MSK_PRF_SALT`, read
   `results.first`. The browser's own contextualization produces the canonical value `X` for
   iCloud/1Password/security-key wallets (bound to slot `first`) **and** for GPM wallets (bound
   to slot `second` — GPM doesn't blend on iOS, so its `second` output IS the browser value).
   The persisted `prfSlot` records which value the account was bound to; it never changes the
   browser ceremony. Cross-surface rows in the [test plan §6](./08-test-plan.md#6-cross-surface-parity-qa-manual-matrix-real-devices)
   validate this empirically per provider.
4. `MSK = Fr.fromBufferReduce(prfOutput32)`; then step 5 of
   [§2](#2-the-exact-derivation-chain-mobile-with-refs) verbatim — same artifact, `salt = Fr(1)`.
5. Sign txs with the same credential through the reusable `WebAuthnAlphaAuthProvider`
   (`packages/sdk/src/obsidion/alpha/auth/WebAuthnAlphaAuthProvider.ts:41-66`); witness =
   `pubX ‖ pubY ‖ sig(64, low-S) ‖ authenticatorData(37) ‖ len ‖ clientDataJSON`. The credential's
   pubkey is already enabled on-chain, so signing works with zero on-chain changes.
6. **Verify-before-commit** (the invariant that catches all PRF divergence): after deriving a
   candidate MSK, recompute the address and compare against the identity map / registry before
   accepting — mirror `useAccount` (`packages/front-core/src/hooks/useAccount.ts:181-204`) and
   `selectRecoveredMsk` (`packages/front-core/src/core/services/selectRecoveredMsk.ts`).

Directly reusable pure modules — **status: all wired into `packages/web-wallet` already**:
`mskPrf` is canonical in the sdk (`obsidion/alpha/auth/mskPrf.ts`, pinned to the golden parity
fixture asserted by sdk + mobile + web suites), consumed by `WebAlphaAuthService` together with
`WebAuthnAlphaAuthProvider`; `ObsidionAccountContractManager` /
`ObsidionWallet.deriveAccountAddress` are the address-derivation calls;
`WebPasskeyIdentityMap` is the web breadcrumb store.

## 4. New-account creation in the browser (campaign flow)

Creation in a browser is *simpler* than on iOS: the browser always contextualizes, so a single
`eval.first = MSK_PRF_SALT` yields the canonical `X` — no dual-salt, no AAGUID slot pick. That
value equals what iOS reads for `first`-slot providers, so a browser-born account opens on iOS.
Two caveats:

- Record `prfSlot: "first"` in the (synced) identity map equivalent so iOS knows which slot.
- Safari zeroes ALL platform AAGUIDs on the web (`docs/account/secret-key.md:188-193`) — provider
  identification is impossible at web create; the identity-map breadcrumb is the only signal.
- PRF support in the browser must be feature-detected (`getClientExtensionResults().prf`); no PRF →
  fail creation closed (mirrors mobile's unknown-AAGUID refusal).

## 5. Risks / gaps

1. **Test mode is a different universe.** `IS_TEST_ACCOUNT` uses a random MSK + K256 signer +
   *different account contract class* (`ObsidionAccountAlphaTest`) — never address-compatible.
2. **`web-bench` is NOT a reference for keys.** `packages/web-bench/src/alphaAuth.ts` embeds the
   secret in `user.id` (the superseded scheme) and uses `rp.id = window.location.hostname`. It IS
   a valid reference for the browser signing/witness half.
3. **Apple cross-device `CredRandom` bug** (macOS 26.0–26.3 regression window; 15.x and 26.4+
   good): the same synced credential can yield a different PRF on a different Apple device.
   Mitigations: verify-before-commit (above), and prf-compat's QR/hybrid steer
   (`hints: ["hybrid"]`) to route the assertion to the phone when local derivation mismatches.
4. **Stale docs**: `docs/account/README.md:198` still names RP `obsidion.xyz`;
   `react-native-keys/README.md` documents the deprecated Secure-Enclave signing path. Trust
   `rp.ts` / the sdk `mskPrf.ts` / this doc.

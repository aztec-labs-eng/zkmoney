---
title: Passkey RP ID Scoping
---
# Passkey RP ID Scoping

> **Status: proposal / analysis.** Evaluates how the WebAuthn Relying Party ID
> (RP ID) scopes passkeys, and whether to keep the apex
> domain or move to a dedicated identity subdomain. For the current
> implementation, see
> [`PasskeyAPIMobile.ts`](../../packages/mobile/wallet-mobile/src/platform/passkey/PasskeyAPIMobile.ts).

## Current setup

- RP ID is the apex domain: `PASSKEY_RP_ID = "obsidion.xyz"`
  (`packages/mobile/wallet-mobile/src/platform/passkey/PasskeyAPIMobile.ts`).
- iOS associated domains entitlement: `webcredentials:obsidion.xyz`
  (`packages/mobile/wallet-mobile/ios/walletmobile/walletmobile.entitlements`).
- The app is **native iOS only** today — no web origin in the zone uses these
  passkeys *yet*. But any web content served at the apex (a marketing page,
  blog, or CMS) would be a usable origin for the apex RP ID, whether or not it
  intends to be — see [Best practice](#best-practice).

## Terminology

- **RP (Relying Party)** — the service the passkey authenticates *to* (Obsidion).
- **RP ID** — the domain a credential is bound to; the scoping anchor.
- **RP name** — human-readable label in the OS passkey UI (`"Obsidion Wallet"`);
  cosmetic, not used for scoping.

## How RP ID scoping works

A passkey is bound to its RP ID, and the RP ID is a **ceiling**: an origin may
assert any RP ID that is a *registrable domain suffix* of (or equal to) that
origin's domain.

- RP ID `obsidion.xyz` → usable by `obsidion.xyz` **and every subdomain**
  (`app.obsidion.xyz`, `wallet.obsidion.xyz`, …), automatically. No grant,
  opt-in, or cooperation from the apex is required.
- The reverse is blocked: a passkey scoped to `app.obsidion.xyz` cannot be used
  by `obsidion.xyz` or sibling subdomains.

### Subdomains vs. granting

- **Subdomains** of the RP ID get access **automatically** (suffix rule). This is
  not a grant mechanism.
- Granting applies in two *other* directions:
  1. **Native app → domain.** A native app can't just claim a domain. The
     `webcredentials:` entitlement forces iOS to fetch
     `https://<rp-id>/.well-known/apple-app-site-association` (AASA), which must
     list the app's Team ID + bundle ID. That AASA file *is* the domain granting
     the app. (Android equivalent: `assetlinks.json`.)
  2. **Cross registrable domain.** To let a genuinely different domain
     (`obsidion.app`, not a subdomain) use the credentials, use **Related Origin
     Requests** — host `https://<rp-id>/.well-known/webauthn` listing the allowed
     origins. Subdomains never need this.

## Key constraint: RP ID is effectively permanent

The RP ID is baked into every credential at creation and cannot be migrated
without users re-enrolling. Decide deliberately before there are real users.

The asymmetry that drives the recommendation:

| RP ID choice              | Now      | Later                                   |
| ------------------------- | -------- | --------------------------------------- |
| Apex (`obsidion.xyz`)     | Broad    | **Cannot narrow**                       |
| Subdomain (`id.obsidion.xyz`) | Narrow | **Can widen** via Related Origin Requests |

A narrow RP ID preserves both options; the apex throws one away.

## Best practice

Least-privilege (a dedicated identity host + explicit widening) is the better
modern default. The security upside is small **only while the apex zone serves
no web content at all** — then the credential is reachable solely through the
app (gated by AASA + biometrics). That condition is fragile: the moment any web
page exists at `obsidion.xyz`, the calculus changes.

Two facts make the apex risky here:

1. **The passkey is the transaction signer, not a login factor.** `sign()`
   signs an arbitrary caller-supplied challenge, and that challenge is the
   account authorization message — so an assertion authorizes whatever the
   challenge encodes. The OS prompt shows only the RP (`obsidion.xyz`), never
   the transaction, so an approved ceremony is effectively a blind signature
   over an attacker-chosen payload.
2. **A web page at the apex can drive that ceremony, and AASA can't stop it.**
   `obsidion.xyz` is a registrable-domain-suffix match of `rpId =
   "obsidion.xyz"` (equality counts), so any page served from the apex can call
   `navigator.credentials.get({ rpId: "obsidion.xyz" })`. AASA only governs
   whether the *native app* may claim the domain; it places no restriction on
   browser-side WebAuthn. The app-created passkey lives in iCloud Keychain and
   is discoverable by Safari/AutoFill for the same RP ID, so a browser page in
   the zone can actually find and use it.

So a compromised or XSS'd apex landing page / blog / CMS — exactly the
high-risk, plugin-laden surface least-privilege is meant to wall off — could
trigger a transaction-authorizing assertion. Scoping to `id.obsidion.xyz`
closes this: the apex is **not** a subdomain of `id.obsidion.xyz`, so it can't
assert that RP ID at all (the suffix rule only flows downward).

- **Keep apex `obsidion.xyz`** only if Obsidion stays a single native app **and
  the apex zone serves no web content**. Simpler, nothing to maintain — but a
  future marketing page silently erodes the scoping.
- **Move to a dedicated subdomain now** (cheap while user count ≈ 0) if you
  foresee any of:
  1. **Any web content at the apex** — a landing page, blog, or CMS at
     `obsidion.xyz` shares the *exact* RP ID and can drive assertions (the
     sharpest case, worse than a sibling subdomain).
  2. A web wallet (`app.obsidion.xyz`) **plus** other, less-trusted subdomains
     (marketing, docs) in the same zone, or
  3. The same passkeys usable across genuinely different domains / white-label
     hosts (requires Related Origin Requests regardless).

## Recommended subdomain (if moving)

Use **`id.obsidion.xyz`**.

- Most recognized convention (cf. `accounts.google.com`) and protocol-agnostic —
  survives adding OAuth/OIDC or non-passkey factors, unlike `passkeys.*` /
  `webauthn.*`.
- Distinct from any wallet/app/marketing host, so it stays a clean, lockable
  trust boundary to point Related Origin Requests at.
- Avoid `keys.*` / `wallet.*` — crypto baggage, confusing in a passkey context.

Other acceptable options: `auth.obsidion.xyz` (equally idiomatic),
`accounts.obsidion.xyz` (longer). Avoid `login.*` (implies a web sign-in page).

### Naming principles

- **One purpose only.** The RP host serves nothing but the auth ceremony and its
  `.well-known/` files (`apple-app-site-association`, `webauthn`,
  `assetlinks.json`). No marketing/docs/app UI — isolation is the point.
- **One label deep.** `id.obsidion.xyz` scopes to that host and below; siblings
  like `app.obsidion.xyz` are excluded. Avoid multi-level hosts
  (`auth.eu.obsidion.xyz`) unless regional isolation is truly needed.
- **Pick a name you won't rebrand** — the RP ID is permanent once users enroll;
  favor generic (`id`, `auth`) over product-specific naming.

## If switching: what must change (all three must agree)

1. `PASSKEY_RP_ID` → `"id.obsidion.xyz"`
   (`packages/mobile/wallet-mobile/src/platform/passkey/PasskeyAPIMobile.ts`).
2. Entitlement → `webcredentials:id.obsidion.xyz`
   (`packages/mobile/wallet-mobile/ios/walletmobile/walletmobile.entitlements`,
   and the matching `walletmobileDebug.entitlements`).
3. Host the AASA at `https://id.obsidion.xyz/.well-known/apple-app-site-association`
   with this app's Team ID + bundle ID.

If any of the three disagree, passkey create/get calls fail on device.

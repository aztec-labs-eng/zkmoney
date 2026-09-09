---
title: Wallet entry and the activation hero
---

Handoff plan. Written 2026-09-02 for a session restart; everything below is verified against the
tree unless marked as an assumption.

## What Joe asked for

A user who is off the waitlist lands **in the wallet**, not in a registration wizard. They pick a
name, enter the app, and a hero on Home prompts them to secure it. Clicking that hero opens a
**popup**, not a route change.

Rulings that took several rounds to settle, so do not re-litigate them:

- **Nameless entry must not exist.** The user picks a name before entering. `enterNameless` and the
  "Enter without one" affordance were deleted in PR #1373 and stay deleted.
- **"Activate" means deposit, not name.** The name is reserved at signup; the deposit is what the
  hero chases. Same rule as "skip the deposit, not the name" from the `DepositTermsModal` work.
- Registration pricing is **$5 minimum deposit + $10 tag fee** ($15 unearned total). Corrected in
  `@obsidion/core/constants` by PR #1381; the pair was transposed.

## Current behaviour

`WalletGate` (`src/App.tsx:227`) bounces to `/claim` when `!loadOnboardedIdentity() ||
!hasWalletEntry()`.

`hasWalletEntry()` (`src/features/identity/admission.ts:85`) admits on a settled handle, a cached
campaign grant (`cacheAdmits`), or a `funded`/`confirmed` registration record. So an off-waitlist
user with a saved identity **already** passes the gate. The problem is upstream, in where
onboarding leaves them.

`applyClaimOutcome` (`src/features/onboarding/OnboardingScreen.tsx:617`) is the actual blocker:

```ts
if (outcome.claim.terms?.fee === "0" && !depositIntentRef.current) {
  await finishSignup(handle)
  return
}
setStep("pending")
```

Only a **waived-fee** claim with no deposit intent enters the app. Everyone else parks on the
pending step, staring at a deposit address, even when they are off the waitlist.

`finishSignup` already does the right thing: it calls `completeSignup` when `registrationAdmits(...)`
or a live `checkAdmission` returns granted, and otherwise parks on pending with a queue note. It
needs no change.

Both heroes already exist and both already render on Home (`src/ui/screens/HomeScreen.tsx:120-122`):

- `SecureNameNoticeCard` — "Secure @tag / Deposit $15 … to register @tag", button **"Show deposit
  address"**, currently `navigate("/claim/<tag>")`. This is the activation hero.
- `RegisterNameCard` — "Pick your name", renders only for `identity && !identity.handle`. With
  nameless entry gone this should become unreachable; confirm and delete rather than leave dead.

The popup also already exists. `useRegistrationDepositEntry`
(`src/features/onboarding/useRegistrationDepositEntry.tsx`) returns `{ node, modal }` — an
`ActivityListRow` and a `RegistrationDepositDetailModal`, with `open` held internally and flipped by
clicking the row. It is consumed today only by `useActivityEntries.tsx:367` for the activity feed.

## Plan

1. **Let an admitted user in after the claim.** Widen the `applyClaimOutcome` condition from
   waived-fee-only to any claim without deposit intent: `if (!depositIntentRef.current) { await
   finishSignup(handle); return }`. `finishSignup` already gates on admission, so a queued user
   still parks on pending and an admitted one enters. Someone who pressed "Deposit $15" keeps the
   address on screen, which is what they asked for.
2. **Give the hook an external open trigger.** Return `open`/`setOpen` (or an `openModal` callback)
   from `useRegistrationDepositEntry` alongside `{ node, modal }`. Do not build a second modal — the
   activity feed and the hero must show the same one, or they will drift.
3. **Point the hero at the popup.** In `SecureNameNoticeCard`, replace `navigate("/claim/${record.tag}")`
   with the hook's open callback, and render `{modal}` from Home. The card already reads the same
   record, so it only needs the trigger and the modal mounted beside it.
4. **Delete `RegisterNameCard`** once step 1 lands and nameless identities can no longer be created.
   Check `NameRequiredScreen` and `NameGate` at the same time: they exist to serve nameless accounts
   and may now be dead too. Do not remove nameless *handling* for identities that already exist in
   the wild without checking with Joe first.
5. **Tests.** `test/onboardingPendingStep.test.tsx` is the harness for all of this and already has
   the fixtures (`seedRecord`, `claimWithWaiver`, `walkToPendingWithKeys`). Cover: an admitted
   non-waived claim enters the app instead of parking; a queued one still parks; the hero opens the
   modal without a route change.

## Watch out for

- `depositIntentRef.current` is what separates "I'll do this later" from "Deposit now". Step 1 must
  not swallow that distinction.
- The wallet prefers **signed terms** over its own quote (`signedAmounts ?? chainAmounts`), and
  persists them. A stale `localStorage` terms entry from an earlier claim keeps showing old amounts;
  clear it when testing pricing.
- account-service signs terms from its own env. It was serving `ACCOUNT_REGISTRATION_MIN/FEE=0`,
  which is why the terms screen showed 0 and 0. Fixed on 2026-09-02, but re-check the running
  service's environment before believing a pricing bug is in the wallet.
- The working tree is shared with another Claude session and has changed branch under us more than
  once. Check `git status --short <path>` before editing, and prefer throwaway worktrees under
  `/tmp` for anything that touches git state.

## PR stack at handoff

All against `next` except where noted. None merged at time of writing.

| PR | | state |
| --- | --- | --- |
| #1381 | `fix(core)`: transposed registration fee split | ready |
| #1378 | `fix(front-core)`: fold tags before hashing (loss-of-funds) | ready |
| #1382 | `feat(front-core)`: `availableName` + retry policy | draft |
| #1367 | `chore(web-wallet)`: boot splash copy | draft |
| #1383 | `fix(web-wallet)`: waived-fee label on the terms step | draft |
| #1365 | `feat(web-wallet)`: tag availability while typing | ready |
| #1373 | `fix(web-wallet)`: fold every tag to lowercase — **stacked on #1365** | draft |

#1373 stays red until #1378 and #1382 merge; its ancestry carries neither front-core change. Rebase
it onto `next` once they land.

The work in this plan touches `OnboardingScreen.tsx`, which #1373 also edits. Either stack it on
#1373 or wait for that to merge, otherwise expect a conflict.

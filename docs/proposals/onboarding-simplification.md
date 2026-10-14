---
title: Onboarding from zero
description: >-
  The sign-up zk.money builds on the onboarding-experiment-simple branch: one site, one passkey tap,
  a free tag, the wallet open before any deposit. What the old flow asked for and why, what sybil
  resistance actually needs, what shipped, and what is left for operators and other packages.
---

# Onboarding from zero

Status: implemented on the `onboarding-experiment-simple` branch for the wallet, the sandbox and the public docs. The server-side price is operator configuration; "Operator changes" below lists what production needs before this ships.

## The flow

1. Open `zk.money`. One button, "Create your wallet". Tap once for a passkey. You are in. One site, one tap, nothing to pay, nothing to type.
2. Home shows a zero balance and "Pick your name". Nothing opens over it.
3. The tag is asked for when it has a job: tapping "Add funds" or "Receive", or the Home card. Picking it shows the deposit address with it, and holds the name for seven days.
4. The first deposit, of any amount from $2, funds you, registers the tag on L1 out of the deposit's own fee, and opens sponsored transactions. The user never meets "registration" as a concept.
5. Sending, paylinks and receive-by-tag unlock when funds land, which is the moment they become usable anyway.

## Why the old flow asked for so much

A brand-new visitor went through two sites and a deposit before seeing anything: the wallet redirected them to the campaign site; the campaign made them reserve a tag and then stopped them at "Tag reserved: earn it free, or buy it and get in today"; "Buy your tag" handed back to a wallet terms sheet titled "Get instant access" with a "Deposit $15.00" button; and the wallet stayed closed until $15 in DAI, USDC or USDT landed on Ethereum with the user paying gas. The public docs gave the desktop app, an outage fallback that only starts Google Chrome, equal billing with the website.

The $15 split as $4.90 tag price, $0.10 to the fee-paying contract, $0.50 sweep fee and a $9.50 minimum. The tag price was there to stop sybil. It does not do that job well:

- Sponsored gas is only valuable to an account with something to do. An empty account can receive and nothing else. The sponsored rail already opens on the deposit that registers the name, so the deposit is the sybil cost. Its $0.35 fee and the user's own L1 gas are the price of an account; the tag price sat in front of that for no extra protection.
- Names only need to be expensive to hold, not to pick. A tag on an unfunded account lapses after seven days. A squatter who wants to keep a thousand names has to fund a thousand accounts.

The wallet's waitlist gate was already hard-coded off, so the "pay to skip the queue" reason for closing the wallet until the deposit had gone too. The deposit was gating first impressions and nothing else.

## What a user actually needs

A key, which is the one unavoidable tap. An account, which is free to derive from it. Funds, without which nothing else matters. A tag is the product's best idea but not a prerequisite for any of the three, so it stops gating them.

## Shipped

**Wallet** (`packages/web-wallet`)

- The wallet no longer redirects fresh visitors to the campaign site. Sign-up starts on the wallet's own landing: one button, "Create your wallet", and a "Sign in" link.
- That button runs the passkey ceremony and saves an account with no name. There is no tag field and no terms sheet. The laptop phone-steps gate and the in-app-browser card keep their places, since both sit on the ceremony itself.
- The tag step ("Pick your tag", one field, "Claim tag") is reached from Home's "Pick your name" card and from Add funds, Send, Receive and Withdraw, which all need a name. Claiming it there shows the deposit address at once. A claim link still opens on its name.
- A signup that did not ask for a deposit address goes straight into the wallet after the claim. The pending step with the address is reached from Home or the claim route over the durable record.
- Home's activation card reads "Add funds to keep @tag. Your first deposit becomes your balance and activates @tag." with the hold's end. Home's deposit action opens it.
- The sheet behind "Add funds" quotes $2, asks the user to send at least that, and says what happens: it becomes the balance and activates the tag. "Get instant access" and "Activate account" are gone.
- Feedback sheets say why a send failed, and a build with no relay (the desktop app) says so instead of showing a form that cannot send.

**Pricing**

- `REGISTRATION_ASK_DEPOSIT_TOTAL` is $2 for both schedules. The ask sits a dollar over the $1.00 floor that a sweep fee of $0.50 and a minimum of $0.50 price, so a deposit swapped from USDC or USDT still clears it.
- The sandbox schedule, the account-service example env, and the infra manifest defaults all price the tag at the sweep fee alone, with a $0.50 minimum on both schedules. The earned schedule is now the same as standard; the campaign's referral program keeps working but no longer changes the price.

**Campaign site** (`packages/launch-campaign-web`)

- "Tag reserved" reads "Your wallet is ready. Add funds whenever you like." and its gradient action is "Open your wallet". The price helper under it names fees, not a tag price.
- The invite rule is stated where the link is shared: a friend who opens the link and reserves a tag counts; signing in alone does not.

**Public docs** (`packages/desktop-download-web`)

- "Get started" says where to sign up and which browsers work, tells people not to start with the desktop app, and walks the new flow with its real figures. "Limits" and the FAQ quote the free tag and the $2 first deposit.
- The desktop guide opens with "Do you need it?", names Brave as unsupported by the app, and explains the macOS "modify other apps" prompt. The passkey guide explains why the same Apple ID is not enough for Chrome on a Mac.

**Desktop launcher** (`packages/web-wallet-desktop`): its "Chrome not found" message says which browsers cannot run it and that the website works in all of them.

## Operator changes before this ships

1. Rotate the account-service schedule in each tier: `ACCOUNT_REGISTRATION_FEE`, `ACCOUNT_REGISTRATION_MIN` and `ACCOUNT_REGISTRATION_EARNED_MIN` to `500000000000000000`. The runbook in `iac/docs/services.md` has the commands. A fee below the deployed RegistrationSIPA's sweep fee reverts every sweep, so run its check first.
2. Decide what the referral program pays now that the tag is free. The campaign still credits a referral when the invitee reserves a tag through the link; the reward it buys no longer exists.

## Left for other packages

- **Desktop app: stop spawning Chrome as a child process** so macOS stops attributing Chrome's self-updates to zk.money Desktop and stops gating its passkey access on the app's identity. LaunchServices (`open -n -a`) or a helper that disclaims responsibility; the DevTools pipe on fds 3 and 4 moves to a port.
- **Docs nav:** move "Download the desktop app" into the "Run zk.money locally" group's own page.
- **Laptop sign-up without the phone.** The QR-code route exists to guarantee the passkey is synced, but the authenticator already reports backup eligibility. Accepting a synced local passkey from an allowlisted manager and refusing only device-bound ones removes the last awkward step on a computer. Needs the passkey owners to confirm there is no PRF reason behind the current rule.
- **Analytics consent after Home, not before it.** The consent dialog opens on "All set!", one modal before the first screen.
- **Desktop feedback:** proxy `/svc/usage` through the desktop local server as `/svc/predicate` already is.

## Verification notes

- Unit suites: see the PR for totals. On a Node 26 machine every storage-clearing test needs `NODE_OPTIONS=--no-experimental-webstorage`.
- The e2e walkers in `packages/web-wallet/e2e` were rewritten to the new flow (landing → passkey → Home, then the address from the claim route) but need a sandbox run; they were not executed on this branch.
- UI captures of the landing, the passkey sheet, and the pending sheet were taken with `pnpm ui:capture`.

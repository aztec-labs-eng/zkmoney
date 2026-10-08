---
title: Feature tutorial video — the agent prompt
---

# Feature tutorial video — the agent prompt

A reusable prompt for producing a polished tutorial video for a shipped zk.money feature. Paste the feature's details at the top of the block below and hand the whole thing to a fresh agent session. It works for any feature and can be run once per shipped feature, in parallel.

Adapted from a Devin-shaped original. Three things changed structurally rather than by find-and-replace: there is no capture kit here, so the prompt builds one on the Playwright setup the repo already runs; `?demo=<scenario>` replaces "find a demo repo"; and two safety rules were added that the original has no analogue for — never record against real money, and never record with analytics consent on.

## How the agent gets an account and money

Four options, cheapest first. The agent should take the highest one that shows the feature honestly, and only ask a human when it genuinely cannot proceed.

| Tier | Approach | Human needed | Use when |
| --- | --- | --- | --- |
| 1 | `?demo=<scenario>` fixtures | None | The feature is UI or navigation and needs no real state transition. **Default.** |
| 2 | Agent creates its own account: virtual authenticator + scripted deposits on a local sandbox | None | The feature needs real proving, a real send, a real deposit or withdrawal. |
| 3 | Agent creates an account on testnet, a human deposits into it | Deposit only, once | The feature must be shown on testnet rather than a local sandbox. |
| 4 | A human signs in with their own passkey | Present for every ceremony | Only when the feature *is* a real-device passkey ceremony that tiers 1–3 cannot reproduce. |

**Tier 2 is the one to reach for, and it is fully autonomous.** The repo's e2e layer already mints software passkeys: `addVirtualAuthenticator` in `packages/web-wallet/e2e/support/browser.ts`, with `laptop` and `phone` posture, used across the `payments`, `bridge` and `paylink-swap` suites. `e2e/support/` also holds `l1.ts`, `chain.ts`, `wallet.ts` and `onboarding.ts` for deposits and account setup, and `global-setup.ts` wires it together. Against a local sandbox, an agent can create an account, deposit money into it, and drive a complete flow with no human in the loop and no real value at risk.

**Prefer an agent-created account over a human's passkey, always.** A passkey is bound to its device, so a human has to be physically present for every ceremony, which makes re-takes expensive. It also puts that person's real tag, balances and history on camera in a product whose whole claim is that those stay private. A disposable account holding only sandbox or testnet money has neither problem.

**If the agent needs tier 3 or 4, it must say so explicitly and stop** — naming the account or address to deposit into, and the amount — rather than faking the flow or quietly dropping to a weaker demonstration.

---

Create a polished tutorial video that teaches new users how to use this new zk.money feature, and open a draft PR that adds it to the repo.

New feature: <paste the feature details: a Linear ticket (ULT-###), a PR description, a release note, or a short description>

That is all the input you get. Work out everything else yourself.

## How to build it

There is no capture kit in this repo yet. On the first run, build one at `tutorials/_kit/` and write `tutorials/README.md`; on later runs, reuse it and copy the structure of the existing tutorial folder closest to this feature (`capture.mjs`, `shots/beats.json`, `spec.js`). If none is close, start from the simplest one.

Build the kit on **Playwright**, which this repo already runs. `packages/web-wallet` has `pnpm test:e2e` (plus `:headed`, `:ui`, `:debug`), a `playwright.config.ts` that already captures `video` and `trace` on failure, and per-flow e2e suites under `e2e/` (`onboarding`, `payments`, `paylink-swap`, `bridge`, `migration`, `preflight`, `support`). Flip video to always-on at 4K device scale, screenshot per beat, and render deterministically. Do not invent a second browser-automation stack alongside Playwright.

**Research and understand the feature.** Starting from the details above, find everything else yourself:

- **Reference material**: the specs in `docs/` (start at `docs/README.md`), the Linear ticket, the PR that shipped it, and the design-system Storybook in `packages/design-system`.
- **Where it lives**: the browser wallet (`packages/web-wallet`), the iOS app (`packages/mobile/wallet-mobile`, SwiftUI screens via Expo Modules), the launch campaign (`packages/launch-campaign-web`), the paylink landing pages (`packages/paylink-web`), or the Electron desktop wrapper — and the entry point a new user would actually find.
- **Setup**: which network (sandbox vs testnet), which services must be running (`aztec start --local-network`, `config-service`, `zkmoney-api`), whether it needs a passkey, an account with money in, or a tag. See "How the agent gets an account and money" above before assuming a human is required.
- **Demo material**: prefer `?demo=<scenario>` in the web wallet. It seeds fixture data so the whole UI can be navigated with **no Aztec node, no L1 chain and no passkey**. Existing scenarios: `recovery` (the bare `?demo` default), `activity`, `fresh`, `funded`, `empty`, `contacts`, `contact-search`, `share-retry`, `share-long`, `onboarding`. If none fits, add a scenario to `src/dev/demoScenarios.json` rather than recording against live state. Two params go further: `flowFixture=<state>` drives operation/signing states (and latches in sessionStorage across navigations), and `flowEntry=visitor` rewrites the URL to a deterministic paylink fragment on every load — so mid-flow `?mock=` gotos on `/link` keep the same link. The claim path's timing reads are stubbed in fixture mode (`viewLink` returns a `claimableFrom` in the past; the App node answers `getBlockNumber`/`getBlockData` off the wall clock), so "Claim your payment" offers Accept instead of sitting on "Checking…".
- **The goal**: write one sentence saying what the viewer should be able to do after watching. Every beat serves that sentence.

Then try the feature yourself once, off camera, end to end, and note what visible result proves it worked. If the docs and the product disagree, follow the product and mention the mismatch in the PR. If a blocker only a human can resolve stops you, say exactly what's needed in the chat and stop, rather than faking the flow.

**Never use real money.** Capture against the sandbox or testnet only. Never record a flow signed by a mainnet key or moving real value, whatever the feature is.

**Never pollute analytics.** Demo mode reports as analytics-disabled by design, so `?demo` captures emit nothing. If a feature genuinely cannot be shown in demo mode, capture with analytics consent **off**, or you will inject fake events into the real PostHog funnels and corrupt the dashboards the team reports on.

**Plan the shots.** Write a short shot list of 6–12 beats: the golden path from a clean start to a visible end result. Each beat is one action plus one short caption. If the feature mostly runs in the background (a withdrawal finalizing, a deposit being swept, a relayer settling), show how it is set up and triggered, then cut to the result.

**Set up off camera.** Do any setup the feature needs but the tutorial isn't about (services running, an account created, a contact added, a balance seeded) before capturing, and record it for the cleanup note.

**Clean the state.** Clear anything left from earlier attempts or earlier takes: wallets, tags, contacts, paylinks, pending deposits and withdrawals, and browser storage (`localStorage`, OPFS-sqlite, the `zkm_bid` metrics id). `wipeBrowserData` in `e2e/support/browser.ts` does most of this. A demo scenario resets cleanly, which is most of why you should prefer it. Repeat between takes.

**Capture the real product.** For the browser wallet, campaign and paylink pages, drive Chromium through Playwright and take a screenshot per beat. For the iOS app, capture the Simulator (`xcrun simctl io <device> recordVideo`) or a device screen recording, and keep the same output format and style; the SwiftUI PreviewApp and StorybookApp are for component shots, not user flows. Before capturing, make sure there are no dev-only affordances, dismissible banners, console overlays, stale items in view, or real secrets on screen. Note that production builds drop the demo chunk entirely, so demo captures come from a dev build — hide anything dev-only that appears because of it. If a live take is not smooth, re-capture rather than shipping a rough take.

**Mask what the product itself promises to protect.** This is a privacy wallet, and the consent copy tells users their exact amounts, addresses and tags are never shared. A video that displays a real tag, a real L1 address or a real balance contradicts the product. Use obviously fictional tags and fixture amounts, and mask anything real that survives. `hideL1AccountCode` in `e2e/support/browser.ts` is a precedent for this.

**Edit in `spec.js`.** Holds, captions, speed badges, skips. A wait beat lasts as long as the real gap to the next kept frame (divided by speed), so when you skip a range, give the last kept frame before it an explicit hold. Otherwise the whole skipped wait comes back as one long still. Don't keep frames showing prompts, errors or options the video never explains; skip them or address them on camera.

**Build.** Run `bash tutorials/_kit/tools/build.sh <folder>`, then make a 1080p preview for review.

**Review the frames.** Pull frames every few seconds, at every caption and at any timestamp the reviewer mentioned, and look at them. Check that each click lands on the control the caption describes, that no text is oversized or half-loaded, and that nothing stale is on screen. Fix and rebuild before handing off.

## Every narrated action must be real

- If a caption says "tap Send", the capture must click the actual Send control, and the script must confirm the click did what the caption says (a sheet opened, a balance changed, a row appeared).
- Find targets by their real DOM element or SwiftUI accessibility identifier, never by a loose text match that could pick a nearby look-alike — amounts, tags and tokens repeat across this UI.
- Make every effect visible. Choose targets whose result isn't already on screen.
- Don't show a step whose result is already on screen. Reset the view first, then open it the way a new user would, and check that it opened.
- Never ship a frame showing a loading skeleton, a shimmer placeholder, oversized text, an empty picker, or a proving spinner at the wrong pixel ratio.

## Style rules

**Format**

- 3840×2160, 60 fps, 16:9, H.264 High, AAC 48 kHz.
- Open on the zk.money mark and a short title with a one-line subtitle. Never write "zk.money tutorial" on the title card.
- End on the outro card with a short takeaway line.
- Use the product's own palette, not invented brand colours: canvas `#181818`, deep surface `#070707`, primary text `#FDFDFD`, secondary `#BFC2D7`, and the brand gradient `#A000FF → #0099FF`. Typefaces are Inter and Sen. Dark only — there is no light theme.

**Pacing**

- Length is whatever the flow needs. Most run 45–90 s.
- Every caption stays on screen long enough to read: at least about 2.6 s, longer for long captions. The video slows down to make room; the caption is not just left up longer over faster footage.
- No dead air. **Proving is the defining wait in this product** — a private transaction can take 10–30 s on device. Never show it in real time: cut it to a short sped-up montage (about 10–12 s, with a "Sped up" badge) and land on the result. The same goes for deposit sweeps and L1 withdrawal waits, which can take minutes to hours and should be cut to the outcome.
- Never make the viewer wait on typing. Short inputs can type in with typing sounds matching the visible text. For long inputs or a pasted address, drop the finished text in at once as a still beat (`kind: 'still'`), with no typing sound.

**Camera**

- Zoom sparingly, and only when a small control would otherwise be unreadable (an amount field, a token picker, a toggle). Cap zoom at 1.3×.
- Once inside a working view where context matters (the wallet home, an activity feed, a settings page), stay zoomed out. Set `noZoom: [['<first such shot>']]` in `spec.js`.
- Never let the cursor cover text the viewer needs to read. Hide it with `cursor: false` while that text is on screen.

**Captions**

- One short, plain-English line per beat (under about 10 words).
- Kit defaults: 1.18× size, no arrows, auto-placed in clear space. Never cover the control being used.
- Captions about a whole page or section always sit at the bottom: set `capPos: 'bottom'` and give each stop at least about 3 s.
- Light subtitles only where they help. Don't caption every click.

**Content**

- Show the real product flow, including the choices a user would actually make (network, token, fee payment, withdrawal method, recipient by tag vs address) where they matter to the feature.
- Let the wallet behave as it naturally does. Don't stage outcomes it wouldn't reach on its own.
- Don't explain zero-knowledge proving unless the feature is about it. Show the outcome.
- If the feature has a quick "try it" entry point, end by pointing it out.

**Audio**

- The music bed is quiet, below UI clicks, typing and caption pops. Typing sounds play only while text is visibly appearing.

## Deliverables

- A **draft** PR (`gh pr create --draft`, per the repo's workflow rule) containing the folder (MP4, poster, `capture.mjs`, `shots/`, `spec.js`) and a new row in the `tutorials/README.md` table.
- The 1080p preview attached in the chat.
- A short note, in the PR description too, listing everything the capture touched in real systems (accounts or tags created, paylinks made, testnet money moved, services started, any analytics events that escaped), so it can be cleaned up, plus any mismatch you found between the docs and the product.
- In the PR description, also state what you worked out on your own: the one-sentence goal, the sources you used, which surface the feature lives on, the account tier and demo scenario or fixtures used, and any setup you did. A reviewer should be able to check your reasoning at a glance.

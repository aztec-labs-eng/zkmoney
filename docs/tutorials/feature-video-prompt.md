---
title: Feature tutorial video: the agent prompt
---

# Feature tutorial video: the agent prompt

Paste the feature details into the block below and hand it to a fresh agent session. One session per feature; they can run in parallel.

---

Make a tutorial video that teaches a new user this zk.money feature, and open a draft PR that adds it.

Feature: <a Linear ticket (ULT-###), a PR, a release note, or a short description>

Work out everything else yourself.

## Account and funds

Take the first tier that shows the feature honestly.

| Tier | Approach | Human needed | Use when |
| --- | --- | --- | --- |
| 1 | `?demo=<scenario>` fixtures | None | UI or navigation with no real state change. **Default.** |
| 2 | Own account on a local sandbox: virtual authenticator (`e2e/support/browser.ts`) and scripted deposits (`e2e/support/l1.ts`, `wallet.ts`, `onboarding.ts`) | None | The feature needs real proving, a send, a deposit or a withdrawal. |
| 3 | Own account on testnet, a human deposits | Once | It must be shown on testnet. |
| 4 | A human's passkey | Every ceremony | The feature *is* a real-device passkey ceremony. |

Never use a human's account when tiers 1 to 3 work: it puts their real tag and balance on camera. If you need tier 3 or 4, say so and stop, naming the address and amount to deposit. Never fake the flow or quietly fall back to a weaker demo.

## Hard rules

- **No real funds.** Sandbox or testnet only. Never record a mainnet key or real value.
- **No analytics.** Demo mode emits nothing. Outside it, capture with analytics consent off, or the PostHog funnels get fake events.
- **Mask what the product protects.** Fictional tags and fixture amounts only; no real tag, L1 address or balance on screen (precedent: `hideL1AccountCode`).
- **Every narrated action is real.** A caption that says "tap Send" means the capture clicked the real Send control and checked its effect. Target real DOM elements, never loose text matches; amounts and tags repeat across the UI.
- **No dev artifacts on screen:** banners, overlays, skeletons, shimmer, half-loaded or oversized text, stale rows.

## How to build it

1. Read `tutorials/README.md` for the kit, the demo scenarios and the workflow. Copy the closest existing tutorial folder.
2. Research the feature: `docs/README.md`, the ticket, the shipping PR, `packages/design-system`. Find where a new user would meet it. Write one sentence saying what the viewer can do afterwards; every beat serves it.
3. Run the feature once off camera and note what visible result proves it worked. If docs and product disagree, follow the product and note it in the PR.
4. Plan 6 to 12 beats: one action and one short caption each. If no demo scenario fits, add one to `src/dev/demoScenarios.json`.
5. Do unrelated setup off camera. Clear state between takes (`wipeBrowserData`).
6. Capture, edit `spec.js`, build, then pull frames at every caption and look at each one. Re-capture rough takes.

## Style

- 3840×2160, 60 fps, H.264 and AAC 48 kHz, plus the mobile cut. Most films run 45 to 90 s.
- Open on the zk.money mark with a short title and subtitle (never "zk.money tutorial"); end on the outro card with a takeaway.
- Product palette and fonts only (Sen, Inter), dark only.
- Captions: under about 10 words, at least 2.6 s on screen (slow the video, don't speed the footage), never over the control in use, page-level captions at the bottom. Don't caption every click.
- Proving, deposit sweeps and L1 waits: cut to a short "Sped up" montage and land on the result. Long inputs drop in as a still, with no typing sound.
- Zoom only to make a small control readable, at most 1.3×; stay zoomed out in context views. Hide the cursor over text the viewer reads.
- Show the real choices a user makes where they matter. Don't stage outcomes, and don't explain proving unless the feature is about it.
- Music sits below clicks, typing and caption pops.

## Deliverables

- A **draft** PR with the folder's source (`capture.mjs`, `spec.js`, `shots*/` JSON, any renderer) and a row in the `tutorials/README.md` index. Videos, posters and frames are gitignored outputs; never commit them.
- The 1080p preview attached in chat.
- In the PR description: the one-sentence goal, the sources used, the surface, the tier and scenario, any setup, the docs-versus-product mismatches, and everything the capture touched in real systems (accounts, tags, paylinks, testnet funds, services, stray analytics) so it can be cleaned up.

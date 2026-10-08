# Tutorials

Polished tutorial videos for shipped zk.money features, captured from the real web wallet and rendered deterministically from this repo.

The reusable prompt that defines the process — account tiers, safety rules (never real money, never analytics on), style rules, deliverables — is [`docs/tutorials/feature-video-prompt.md`](../docs/tutorials/feature-video-prompt.md).

## The kit

`tutorials/_kit/` is the capture/edit/render pipeline. It is built on the wallet's own `pnpm ui:capture` machinery (`packages/web-wallet/scripts/ui-capture/`): the same demo-scenario fixtures, the same loopback Vite server with blocked external traffic, the same Playwright Chromium. It adds what a video needs on top: a frame recorder, beat anchors, and an ffmpeg render that composites captions, zooms, cursor pulses, cards and a synthesized soundtrack into a 3840×2160 60fps H.264 MP4.

| File | Role |
| --- | --- |
| `_kit/lib/capture.mjs` | Drives the wallet through a step plan; records timestamped 4K PNG frames, beat anchors, click/keystroke events, and per-beat proofs into `shots/`. |
| `_kit/lib/timeline.mjs` | Pure mapping from `spec.js` + `beats.json` to render segments (holds, skips, speed, stills, zoom, caption minimums). |
| `_kit/lib/render.mjs` | ffmpeg pipeline: segment encodes → concat → synthesized audio → MP4 + 1080p preview + poster. |
| `_kit/lib/cards.mjs` | Renders title/outro cards, caption pills, badges and the cursor ring through Chromium with the product's Sen font (no drawtext dependency). |
| `_kit/lib/audio.mjs` | Mixes the soundtrack: backing loop + click blips, keystroke ticks and caption pops. No audio assets. |
| `_kit/lib/music.mjs` | Synthesizes the lofi backing loop to a WAV: triplet-swing boom-bap kick, dusty snare on 2 & 4, quiet swung hats, vinyl crackle, lazy sub bass, strummed Rhodes seventh chords with tape warble over Cmaj7–Am7–Fmaj7–G7 at 76 BPM. Deterministic — same seed, same track. |
| `_kit/lib/sting.mjs` | Synthesizes the bouncy hip-hop bed (`music: "sting"`): driving 8th-note bass ostinato, taunting sing-song lead, comic timpani stabs, fill pickups every 4th bar, hard-stop accent on the last downbeat. Any duration; also used by `im-back`. |
| `_kit/lib/coins.mjs` | Coin-rain overlay: seeded physics sim + transparent PNG-sequence renderer (`outro.coins: true` on the spec rains $ coins over the outro card and drops the coin pile bottom-right; clink SFX baked into the mix). |
| `_kit/lib/frames.mjs` | Review tool: dumps review JPGs from the built video. |
| `_kit/tools/build.sh` | `bash tutorials/_kit/tools/build.sh tutorials/<name> [mobile]` — the render. |
| `_kit/tools/frames.sh` | `bash tutorials/_kit/tools/frames.sh tutorials/<name> [--variant mobile] [--every 3] [--at 4.2,19.8]` — review frames. |

### Requirements

- Built web-deps (`pnpm build:web-deps`) — the capture server resolves `@obsidion/*` dists.
- Playwright Chromium (`pnpm exec playwright install chromium` in `packages/web-wallet`).
- `ffmpeg` + `ffprobe` on PATH (`brew install ffmpeg`), or `TUTORIAL_FFMPEG`/`TUTORIAL_FFPROBE`.

### A tutorial folder

```
tutorials/<name>/
  capture.mjs        — the step plan: ui-capture actions + {beat:"id"} anchors
  spec.js            — the edit: captions, holds, skips, speed, zoom, stills,
                       music (default on; false, {bpm, seed} or "sting" to
                       change), outro.coins (coin rain on the outro card)
  shots/             — beats.json, report.json and build.json committed (the
                       timing contract); NN-<id>.jpg proofs stay local
  shots-mobile/      — same, from the mobile capture
  <name>.mp4         — 3840x2160 60fps H.264 + AAC 48kHz (gitignored)
  <name>-mobile.mp4  — 1170x2532 portrait phone-layout cut (gitignored)
  preview-1080p.mp4 / preview-mobile.mp4 — review copies (gitignored)
  poster.png / poster-mobile.png         — stills (gitignored)
  .frames*/          — gitignored raw frames + generated overlays/segments
  review*/           — gitignored review dumps from tools/frames.sh
  soundtrack*.wav    — gitignored generated audio

Media is output, not source — nothing in the tree is required to review or
re-derive a cut. Rebuild everything with `tools/build.sh <name>` from a clean
clone; the renders, posters, proofs and soundtracks all regenerate locally.
```

### The workflow

1. `node tutorials/<name>/capture.mjs` — produces `shots/` + `.frames/`.
2. Edit `spec.js` against `beats.json` (holds, captions, skips, zoom).
3. `bash tutorials/_kit/tools/build.sh tutorials/<name>`.
4. `bash tutorials/_kit/tools/frames.sh tutorials/<name> --at <caption times>` and look at every pulled frame. Fix, rebuild, repeat.

`spec.variants.<variant>.beats` layers per-beat overrides onto the shared spec for one cut only, e.g. `capPos: "top"` on the phone where a sheet's CTA sits at the bottom edge. An `eval` step takes an optional `arg`, passed to `fn` in the page.

Add `--mobile` to the capture and `mobile` to the build for the portrait cut: the wallet's own phone layout (≤640px) at 390×844 css, DSF 3 → 1170×2532. One `spec.js` drives both; capture scripts branch individual steps with `mobile ? … : …` where the phone UI differs (nav sits behind "Open menu", the Contacts search is always inline, paylink creation lives under Send → "Send via paylink").

Every action a caption names is a real click/fill the capture performed — beats are anchored to measured times, so a caption can never describe something that didn't happen on camera. Demo mode (`?demo=<scenario>` + `flowFixture` params) keeps the capture off every real network, with analytics off and no real money.

## Index

| Tutorial | Feature | Surface | Demo scenario | Source |
| --- | --- | --- | --- | --- |
| [your-name-private-payments](./your-name-private-payments/) | Five-second brand cut: public Ethereum activity → public name, private payments | Brand motion | Placeholder tag and masked fields | `film.html`, `audio.mjs`, `render.mjs` |
| [paylink-product-demo](./paylink-product-demo/) | Actual wallet demo: create/copy a paylink, claim to Ethereum, or start signup and see a labeled post-setup fixture | Web wallet | `funded`, `onboarding`, `fresh`; simulated transactions and signup outcome | `capture.mjs`, `spec.js` |
| [one-link-two-ways](./one-link-two-ways/) | 28-second paylink product film: send anyone a link; claim to Ethereum or a new zk.money account | Illustrated brand motion | Masked placeholders; repository icons | `film.html`, `audio.mjs`, `render.mjs` |
| [privacy-by-default](./privacy-by-default/) | 12-second vertical brand ident with automatic privacy masking | Brand motion | Neutral placeholder digits; repository icons | `film.html`, `audio.mjs`, `render.mjs` |
| [say-no-more](./say-no-more/) | 58-second two-phone promo: a text thread, a $100 paylink from Mom, claimed by the kid | Animated chat + live web-wallet frames on both phones | Fresh `funded` captures with `flowFixture=success`, `flowEntry=visitor`, `balanceFixture` | `capture.mjs`, `spec.js`, `page.js`, `film.mjs` |
| [close-the-diary](./close-the-diary/) | 34-second public-diary concept film for X | Motion design + wallet still | Fictional ledger + existing funded demo screenshot | `film.html`, `render.mjs` |
| [main-character](./main-character/) | Playful 44-second product promo: tag, funding, and paylinks | web-wallet montage | Existing `onboarding` + `funded` captures; simulated outcomes | `capture.mjs`, `spec.js`, `render.mjs` |
| [onboard-fund-paylink](./onboard-fund-paylink/) | Claim a tag, deposit money to the fresh L1 address, send a paylink | web-wallet | `onboarding` + `funded` + `flowFixture=success` | `capture.mjs`, `spec.js` |
| [create-account](./create-account/) | Create a zk.money account: tag, passkey, first L1 deposit | web-wallet | `onboarding` + `funded` | `capture.mjs`, `spec.js` |
| [add-contact-pay](./add-contact-pay/) | Search a @tag, add the contact, send them money | web-wallet | `contact-search` + `flowFixture=success` | `capture.mjs`, `spec.js` |
| [claim-payment](./claim-payment/) | Claim a payment link while signed in: Accept → notifications → receipt | web-wallet | `activity` + `flowFixture=success` + `flowEntry=visitor` | `capture.mjs`, `spec.js` |
| [onboard-via-paylink](./onboard-via-paylink/) | Open a paylink with no account — sign up inside it, claim on landing | web-wallet | `onboarding` + `funded` + `flowFixture` + `flowEntry=visitor` | `capture.mjs`, `spec.js` |
| [withdraw-fresh-address](./withdraw-fresh-address/) | Withdraw to a fresh address: verdict check, gas arrives as ETH, two sponsored burns | web-wallet | `activity` + `flowFixture=success` | `capture.mjs`, `spec.js` |
| [send-paylink](./send-paylink/) | Send money with a paylink: amount + note, expiry, review, passkey, copy the link, then the recipient opens and accepts it | web-wallet (sender) + web-wallet (recipient) | `activity` + `flowFixture=success`; recipient `funded` + `flowEntry=visitor` | `capture.mjs`, `spec.js` |
| [share-a-paylink](./share-a-paylink/) | 70-second two-phone tutorial: the sender builds a $100 paylink, it lands in a chat, the recipient — no account — signs up on the link (no deposit needed) and accepts, with the Ethereum route shown as the alternative | Animated chat + live web-wallet frames on both phones | `funded`/`empty`/`onboarding` captures with `flowFixture=success`, `flowEntry=visitor`, `balanceFixture`, `handle=maya`, a `domain/info` route stub | `capture.mjs`, `spec.js`, `page.js`, `film.mjs` |
| [five-hundred-tags](./five-hundred-tags/) | 15-second 9:16 milestone film: 500 tags claimed → "Make yours next." → claim CTA | Motion design | n/a (pure canvas render) | `film.html`, `render.mjs`, `audio.mjs` |
| [private-by-default](./private-by-default/) | 12-second 9:16 brand ident: a balance arrives, the eye-off closes over it, "Private by default." → launch CTA; loop-friendly | Motion design | n/a (pure canvas render) | `film.html`, `render.mjs`, `audio.mjs` |
| [all-in-one-place](./all-in-one-place/) | 36-second 16:9 product walkthrough: real Home, Send, Receive and Deposit screens in one floating window, then two text beats and a spinning-coin CTA | Motion design + live web-wallet screens | `activity` | `capture.mjs`, `film.html`, `render.mjs`, `audio.mjs` |

Feature tutorials ship a desktop cut (`<name>.mp4`, 3840×2160) and a mobile cut (`<name>-mobile.mp4`, 1170×2532) — same spec, same beats, the wallet's own phone layout.

The `main-character` product promo ships a landscape 4K master and 1080p preview; it is an edited montage of existing mobile demo screens.

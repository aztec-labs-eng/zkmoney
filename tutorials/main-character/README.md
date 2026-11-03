# Private funds. Main character energy.

A 44-second product promo: playful typography, the real mobile wallet UI, the product palette and Sen typeface, and a deterministic original 120 BPM stereo soundtrack. The viewer should understand the path from choosing a tag and funding a wallet to creating and sharing a paylink.

Watch `preview-1080p.mp4`; use `main-character.mp4` for the 3840×2160, 60 fps master. `poster.png` is the cover.

## Sources and capture honesty

This is an edited still-image product montage, not a newly recorded end-to-end transaction. Product screens come from the existing Playwright capture in `../onboard-fund-paylink/shots-mobile/`; copies are preserved here under `shots/source-*`. That capture's `capture.mjs`, `shots-mobile/report.json`, and `shots-mobile/beats.json` document the source actions. The source uses tier 1 demo fixtures: `onboarding`, `funded`, and `flowFixture=success`. Funding and payment outcomes are simulated. A persistent disclosure identifies the footage as a product demo with fictional funds and simulated outcomes. No transaction latency is implied by the edit.

Editorial guidance: `docs/tutorials/feature-video-prompt.md`, `docs/README.md`, `tutorials/README.md`, and the existing onboarding/funding/paylink tutorial. The composition uses existing UI states; it does not modify product screenshots, invent recipient acceptance, or show a real passkey ceremony. This promo intentionally condenses the feature tutorial into a montage; it is not a complete account setup guide.

## Rebuild

From the repository root, with the existing tutorial kit dependencies, Playwright Chromium, and ffmpeg available:

```sh
node tutorials/main-character/capture.mjs
node tutorials/main-character/render.mjs
```

`spec.js` owns the shot order, copy, and durations. `capture.mjs` composes local images with Playwright; it does not navigate to a live app or perform wallet actions. `render.mjs` encodes the master and preview, synthesizes the arranged soundtrack with `music.mjs`, and extracts one review frame per scene. Transient encoding files live in `.frames/`. `shots/build.json` records verified output metadata and scene timings.

## Cleanup and review

This edit touched local output files only. No accounts, tags, paylinks, deposits, or withdrawals were created; no network services were started and no analytics were emitted by this edit. Chromium ran only to compose local image and font data. The source tutorial kit and captures were already present as uncommitted work. Publishing this folder in a standalone PR requires those upstream local assets to be landed or included deliberately.

The soundtrack combines warm electric-piano chords, a syncopated bass line, house drums, stereo percussion, a recurring melodic hook, a breakdown at 21 seconds, and a resolved ending at 39 seconds. Scene transitions receive soft swells. The mix is mastered toward −16 LUFS with a −1.5 dBTP ceiling. Run `node tutorials/main-character/remix.mjs` to update only the audio in both exports.

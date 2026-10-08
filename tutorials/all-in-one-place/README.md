# All in one place

A 36-second product walkthrough for zk.money, rendered at 1920×1080 (16:9), 60 fps, H.264 High, with stereo 48 kHz AAC. `all-in-one-place.mp4` is the master; `preview-1080p.mp4` is the review copy; `poster.png` is the Home beat.

| Time | Sequence |
| --- | --- |
| 0–3.6 | Centered brand claim: "Your money, private by default." over the aurora, no UI |
| 3.6–8.2 | **Home** — balance, requests and quick actions; caption "Everything you hold, in one place." |
| 8.2–13.2 | **Send** — Send via paylink, or pick a contact; caption "Pay a name. Not 42 characters." |
| 13.2–19.2 | **Receive** — Request link and recent contacts; caption "Get paid with one link." |
| 19.2–23.6 | **Deposit** — the token chooser and network; caption "The shortest path in." |
| 23.6–27.7 | Centered text: "Everything a wallet does." |
| 27.7–31.5 | Centered text: "None of what it tells the world." |
| 31.5–36 | The brand coin spinning on its axis, "Explore the zk.money wallet", and the launch.zk.money pill |

The four feature beats are **real screens of the running wallet**, captured by `capture.mjs` and composited into one floating window that holds its position for the whole sequence; the screen inside it cross-dissolves while the floating labels above accumulate. The background is continuous for the whole 36 seconds — drifting aurora, soft clouds, twinkling stars and six thin comet streaks.

## The capture

`capture.mjs` drives the real web wallet on the repo's ui-capture demo server (`packages/web-wallet/scripts/ui-capture/server.mjs`) and screenshots `/`, `/send`, `/receive` and `/deposit` at 1280×800 CSS, DSF 2 — 1.6:1, the aspect the film's window is cut to. It is a tier 1 capture: the `activity` demo scenario, so **no Aztec node, no L1 chain, no passkey, no analytics and no real money**. The browser guard blocks external HTTP and unmocked `/svc/*`, the clock is fixed to the ui-capture fixture time, and `shots/capture-report.json` records the guard verdict.

Everything on screen is demo-fixture data: the tag `@demo.zk.money`, the contacts Ada, Bo, Cleo, Dmitri and Rainbow, the $1,284.50 balance and the requests. `clearOverlays` dismisses the two pieces of first-visit UI the film never explains — the arrival toast and the deposit route's "How do private deposits work?" explainer — exactly as a user would.

Note that the Deposit screen shows **Network: Foundry**, the local sandbox's name. That is the honest state of a sandbox capture, not a production screen.

## Brand sources

The coin is the repository's own sprite, `tutorials/im-back/coin.png`, shared with the `im-back` coin rain. The sprite sits on an opaque black disc, so the film clips the face to the art inside it (`COIN_ART`); the spin is horizontal foreshortening by `cos(angle)`, whose sign flips the face so the back reads as a mirror, with a gradient slab behind giving the disc its thickness and the face dissolving into that rim as it turns edge-on. The font is `packages/web-wallet/public/fonts/Sen-VariableFont.ttf`. The palette is the product's own: canvas `#181818`, deep surface `#070707`, primary text `#FDFDFD`, secondary `#BFC2D7`, brand gradient `#A000FF → #0099FF`.

## Rebuild

```sh
node tutorials/all-in-one-place/capture.mjs          # refresh the four wallet screens
node tutorials/all-in-one-place/render.mjs --stills  # review frames only
node tutorials/all-in-one-place/render.mjs           # the full film
```

`render.mjs --stills --at 5.5,33.4` renders review frames at chosen times, which is how the spin phases and the beat transitions were checked.

The capture needs the browser dependency closure built (`@obsidion/core`, `config-client`, `contracts`, `sdk`, `front-core`, `design-system`, `passkey-web`, `proving-progress`) and, beneath sdk and front-core, the vendored oxide workspace (`node scripts/build-oxide-tee.mjs`, which needs Foundry's `forge` on PATH). `film.html` is otherwise a deterministic canvas timeline: `window.render(t)` draws the frame at `t` seconds, so every build from the same screens is identical. `audio.mjs` generates a soft stereo pad, one restrained tick per screen change, two softer ticks under the text beats, and a warm low note under the end card. No external music or media assets are required.

`shots/build.json` records the verified dimensions, duration, frame rate and audio format.

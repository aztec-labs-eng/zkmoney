# Card recordings

Each card flow becomes `<flow>.mp4` and `<flow>.gif`. The wallet screen recording (a phone at 402 ×
879, real sandbox, real services) is on the left. The hand-drawn sequence diagram is on the right,
and its current step follows the real step times of the recording. The design is in
`vendor/zkmoney-card/design-notes/wallet-integration.md`, sections "Flow inventory" and
"Recordings".

## Files

| File            | What it holds                                                                                                |
| --------------- | ------------------------------------------------------------------------------------------------------------ |
| `sequences.ts`  | The seven flows as sequence steps: lanes, labels, captions and the step IDs.                                 |
| `steps.ts`      | The format of `<flow>.json`, and `stepClock(page, flow)`: `begin()`, `step(id, effect?)` and `save()`.       |
| `frames.ts`     | The Excalidraw scene of each step, rendered to PNG with `mcp-excalidraw-server render`.                      |
| `compose.ts`    | The compositor and its command.                                                                              |
| `sandbox.ts`    | The control routes of the card sandbox (Reap decision, merchant simulations).                                |
| `record.rec.ts` | One test for each flow, and a harness test. `playwright.card.config.ts` collects it; the e2e suite does not. |

## Step times

The recorder writes `<flow>.webm` and `<flow>.json` to `.context/card-recordings/` at the repository
root. `CARD_RECORDINGS_DIR` sets another directory. Each time is in milliseconds from the start of
the video:

```json
{
  "version": 1,
  "flow": "eligibility",
  "video": "eligibility.webm",
  "beginMs": 41250,
  "viewport": { "width": 402, "height": 879 },
  "steps": [
    { "id": "ask-mx", "startMs": 41250 },
    { "id": "compare", "startMs": 41300 }
  ]
}
```

- `beginMs` is the end of the prelude: onboarding, funding, and the steps of earlier flows. The
  compositor leaves out the video before it.
- `steps` has each step of the sequence, in order. `step(id, effect)` marks the time, then waits for
  `effect`: the screen or the service change that the step stands for. `save()` refuses a recording
  with a missing step.

## Record

1. Start the card sandbox with `SANDBOX_CARD=1 pnpm sandbox:up`.
2. Record:

   ```sh
   pnpm card:record
   ```

   - The recorder starts a wallet dev server of its own on `CARD_RECORDING_PORT` (default 5182),
     with the e2e flags (`e2eBuildEnv`) that the virtual passkey authenticator needs. Playwright
     stops it at the end. `CARD_RECORDING_ORIGIN` names a wallet that already runs with those flags
     instead; a wallet without them shows a QR code for a phone at the passkey step.
   - The dev server has `VITE_CARD_ENABLED=true` and reads its profile from
     `e2e/card/profile-server.ts` on `CARD_PROFILE_PORT` (default 5187). That server serves the live
     8083 profile with the card fields of the sandbox (the three services, `cardSandbox`, and the
     registry and the card service account from `card-sandbox.json`). Playwright also starts and
     stops it.
   - `vendor/zkmoney-card` must hold a card commit with the vault service (`3614a91` or later) and
     its built `packages/wallet/dist`.
   - Each flow onboards a new person. Its registration deposit holds 300 dollars more than the
     floor, so the primary balance holds 300 dollars.
   - Long waits, such as the 5-minute withdraw delay of `replace`, are cuts in `<flow>.json`
     (`clock.cut()`). The compositor leaves them out.
   - The browser is a phone: the Pixel 7 profile of Playwright (Chromium, mobile user agent, touch)
     at 402 × 879, with a device scale factor of 1. The passkey lives on the phone's own password
     manager.
   - `CARD_CONTROL_ORIGIN` names the control port of the card services. The default is
     `http://127.0.0.1:5110`.
   - When the sandbox runs from another worktree, `SANDBOX_STATE_ROOT=<that worktree>` points the
     funding script at its oxide manifest.
   - Add `--project card --no-deps -g <flow>` for one flow without the preflight.

## Compose

```sh
pnpm card:compose [flow ...]
```

With no flow, the command composes each flow that has a recording. It needs `ffmpeg`, `ffprobe` and
`npx` (the first run downloads `mcp-excalidraw-server@2.1.2`).

- Both halves are 880 px high: the 879 px of the phone, made even for H.264. The phone video keeps
  its size.
- Each frame of a flow is padded to the largest frame of that flow, then scaled to that height.
- The frame of step k shows from the start of step k to the start of step k + 1.
- After the video ends, its last frame stays beside the final diagram frame for 3 s.
- The GIF has 10 frames per second, 128 colours and a width of at most 1400 px.
- The PNG frames stay in `frames/` of the output directory.

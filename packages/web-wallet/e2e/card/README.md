# Card recordings

Each card flow becomes `<flow>.mp4` and `<flow>.gif`. The wallet screen recording (402 × 879, real
sandbox, real services) is on the left. The hand-drawn sequence diagram is on the right, and its
current step follows the real step times of the recording. The design is in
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
2. Start a wallet with the e2e flags. The virtual passkey authenticator needs them. Without
   `VITE_E2E_VIRTUAL_AUTHENTICATORS`, the passkey sheet shows a QR code for a phone.

   ```sh
   cd packages/web-wallet
   env $(node --input-type=module -e 'import { e2eBuildEnv as e } from "@obsidion/e2e-harness/build-env"; console.log(Object.entries(e).map(([k, v]) => `${k}=${v}`).join(" "))') \
     ENCLAVE_TARGET=http://localhost:5071 RESOLVER_TARGET=http://localhost:5070 \
     pnpm dev --port 5182 --strictPort --host 127.0.0.1
   ```

3. Record:

   ```sh
   CARD_RECORDING_ORIGIN=http://localhost:5182 pnpm card:record
   ```

   - `CARD_RECORDING_ORIGIN` names the wallet. The default is `http://localhost:5180`.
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

- The video is scaled to the height of the diagram.
- Each frame of a flow is padded to the largest frame of that flow.
- The frame of step k shows from the start of step k to the start of step k + 1.
- After the video ends, its last frame stays beside the final diagram frame for 3 s.
- The GIF has 10 frames per second, 128 colours and a width of at most 1400 px.
- The PNG frames stay in `frames/` of the output directory.

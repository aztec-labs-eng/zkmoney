/**
 * On-page controls for the mock Earn rail: the speed the ladders run at, the failure and
 * design-review scripts, and a seeded or emptied move list. Rendered by `EarnScreen` only when
 * `earnMockRailEnabled` and the service is the mock (`isMockEarnService`), so the Sky adapter
 * never shows it. Every change goes to both the service (`setProfile`) and the session latch
 * (`writeEarnMockProfile`), so a reload keeps the choice. Styled by `.ww-earn-mock*` in earn.css
 * with the shared segment and chip classes; every color there is a token.
 */
import { useState } from "react"
import type {
  EarnMockProfile,
  EarnMockScript,
  EarnMockSpeed,
  EarnService,
  MockEarnService,
} from "@obsidion/front-core"
import { EARN_MOCK_SCRIPTS, EARN_MOCK_SPEEDS, writeEarnMockProfile } from "./earnMockOptions"

/** What the balance card's pill says on hover, with the fee caveat the sheets' rows need. */
export const EARN_MOCK_STATEMENT =
  "Moves are simulated. Your Account balance doesn't change. Fees are placeholders."

export const EARN_MOCK_SPEED_LABELS: Readonly<Record<EarnMockSpeed, string>> = {
  realistic: "Realistic",
  fast: "Fast",
  instant: "Instant",
}

/**
 * One toggle per script, worded as the action it performs. `seeded` has no toggle: it is a
 * first-load script, and the "Seed a $1,000 stake" button does the same on demand.
 */
export const EARN_MOCK_SCRIPT_LABELS: Readonly<Record<EarnMockScript, string>> = {
  "stalled": "Stall the relayer",
  "stuck-escrow": "Hold escrow execution",
  "sky-paused": "Pause Sky",
  "cap": "Short capacity",
  "fail": "Fail the burn",
  "frozen": "Freeze withdrawals",
  "reorg": "Reorg last stake",
  "seeded": "Seeded",
  "figma": "Design review (Every month)",
}

/** The scripts the panel offers as toggles, in declared order. */
export const EARN_MOCK_PANEL_SCRIPTS: readonly EarnMockScript[] = EARN_MOCK_SCRIPTS.filter(
  (script) => script !== "seeded" && script !== "figma",
)

/** The mock rail, told apart by the one method the port lacks; the UI never asks which adapter. */
export function isMockEarnService(service: EarnService): service is MockEarnService {
  return typeof (service as Partial<MockEarnService>).setProfile === "function"
}

export interface EarnMockPanelProps {
  service: MockEarnService
}

export function EarnMockPanel({ service }: EarnMockPanelProps) {
  const [profile, setProfile] = useState<EarnMockProfile>(() => service.getProfile())
  const [busy, setBusy] = useState<null | "seed" | "reset" | number>(null)

  const apply = (next: EarnMockProfile) => {
    writeEarnMockProfile(next)
    service.setProfile(next)
    setProfile(service.getProfile())
  }
  const setSpeed = (speed: EarnMockSpeed) => apply({ speed, scripts: profile.scripts })
  const toggleScript = (script: EarnMockScript) => {
    const scripts = new Set(profile.scripts)
    if (scripts.has(script)) scripts.delete(script)
    else scripts.add(script)
    apply({ speed: profile.speed, scripts })
  }
  // The seed writes a record; the refresh rebuilds the list now rather than on the next tick.
  const run = async (action: "seed" | "reset" | number) => {
    setBusy(action)
    try {
      if (typeof action === "number") {
        await service.reset()
        await service.seed(action)
      } else if (action === "seed") await service.seed()
      else await service.reset()
      await service.refresh()
    } finally {
      setBusy(null)
    }
  }

  return (
    <section className="ww-earn-card ww-earn-mock" aria-label="Mock rail controls">
      <div className="ww-earn-mock__head">
        <span>Mock rail</span>
        <p className="ww-earn-mock__statement">{EARN_MOCK_STATEMENT}</p>
      </div>
      <div className="ww-earn-mock__row">
        <span className="ww-earn-mock__label" id="earn-mock-speed-label">
          Speed
        </span>
        <div
          className="ww-earn-seg"
          role="group"
          aria-labelledby="earn-mock-speed-label"
          data-testid="earn-mock-speed"
        >
          {EARN_MOCK_SPEEDS.map((speed) => (
            <button
              key={speed}
              type="button"
              className="zkm-btn-reset"
              aria-pressed={profile.speed === speed}
              data-testid={`earn-mock-speed-${speed}`}
              onClick={() => setSpeed(speed)}
            >
              {EARN_MOCK_SPEED_LABELS[speed]}
            </button>
          ))}
        </div>
      </div>
      <div className="ww-earn-mock__row">
        <span className="ww-earn-mock__label" id="earn-mock-scripts-label">
          Scripts
        </span>
        <div
          className="ww-earn-mock__scripts"
          role="group"
          aria-labelledby="earn-mock-scripts-label"
        >
          {EARN_MOCK_PANEL_SCRIPTS.map((script) => (
            <button
              key={script}
              type="button"
              className="zkm-btn-reset ww-earn-chip"
              aria-pressed={profile.scripts.has(script)}
              data-testid={`earn-mock-script-${script}`}
              onClick={() => toggleScript(script)}
            >
              {EARN_MOCK_SCRIPT_LABELS[script]}
            </button>
          ))}
        </div>
      </div>
      <div className="ww-earn-mock__row">
        <span className="ww-earn-mock__label">Streak preview</span>
        <div className="ww-earn-mock__scripts" role="group" aria-label="Streak preview">
          {[7, 30, 100].map((days) => (
            <button
              key={days}
              type="button"
              className="zkm-btn-reset ww-earn-chip"
              disabled={busy !== null}
              onClick={() => void run(days)}
            >
              {days} days
            </button>
          ))}
        </div>
      </div>
      <div className="ww-earn-mock__actions">
        <button
          type="button"
          className="zkm-btn-reset ww-earn-btn-secondary"
          disabled={busy !== null}
          data-testid="earn-mock-seed"
          onClick={() => void run("seed")}
        >
          Seed a $1,000 stake
        </button>
        <button
          type="button"
          className="zkm-btn-reset ww-earn-btn-secondary"
          disabled={busy !== null}
          data-testid="earn-mock-reset"
          onClick={() => void run("reset")}
        >
          Reset mock
        </button>
      </div>
    </section>
  )
}

import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { SCENARIOS, isScenario, type Scenario } from './flow.ts'
import { Prototype } from './Prototype.tsx'

const DEVICE_W = 402
const DEVICE_H = 875
const BEZEL = 12

function subscribe(cb: () => void) {
  window.addEventListener('resize', cb)
  window.visualViewport?.addEventListener('resize', cb)
  return () => {
    window.removeEventListener('resize', cb)
    window.visualViewport?.removeEventListener('resize', cb)
  }
}
const snapshot = () => `${window.innerWidth}x${window.innerHeight}`

function useViewport() {
  const value = useSyncExternalStore(subscribe, snapshot)
  const [w, h] = value.split('x').map(Number)
  return { w, h }
}

function readScenario(): Scenario | null {
  const s = new URLSearchParams(window.location.search).get('s')
  return isScenario(s) ? s : null
}

function writeScenario(s: Scenario | null) {
  const url = new URL(window.location.href)
  if (s) url.searchParams.set('s', s)
  else url.searchParams.delete('s')
  window.history.replaceState(null, '', url)
}

export default function App() {
  const { w, h } = useViewport()
  const phone = w <= 500
  const [scenario, setScenario] = useState<Scenario | null>(() => readScenario())
  const [run, setRun] = useState(0)
  const [panelOpen, setPanelOpen] = useState(false)

  const pick = (s: Scenario) => {
    setScenario(s)
    setRun((r) => r + 1)
    setPanelOpen(false)
    writeScenario(s)
  }
  const restart = () => {
    setRun((r) => r + 1)
    setPanelOpen(false)
  }

  if (phone) {
    if (!scenario) return <PhoneLanding onPick={pick} />
    const scale = w / DEVICE_W
    return (
      <div className="fullscreen">
        <div className="device" style={{ height: h / scale, transform: `scale(${scale})` }}>
          <Prototype key={`${scenario}-${run}`} scenario={scenario} chrome={false} />
        </div>
        <LongPress onLongPress={() => setPanelOpen(true)} />
        <AnimatePresence>
          {panelOpen && (
            <PhonePanel
              scenario={scenario}
              onPick={pick}
              onRestart={restart}
              onClose={() => setPanelOpen(false)}
            />
          )}
        </AnimatePresence>
      </div>
    )
  }

  const active = scenario ?? 'new'
  const scale = Math.min(1, (h - 48) / (DEVICE_H + BEZEL * 2))
  return (
    <div className="desk">
      <aside className="panel">
        <div className="panel-kicker">zk.money demo</div>
        <div className="panel-title">Onboarding</div>
        <ScenarioPicker value={active} onPick={pick} />
        <button type="button" className="tool-button" onClick={restart}>
          Restart
        </button>
        <p className="panel-note">Everything is simulated. No real passkeys, wallet or network.</p>
      </aside>
      <div className="phone" style={{ width: (DEVICE_W + BEZEL * 2) * scale, height: (DEVICE_H + BEZEL * 2) * scale }}>
        <div className="phone-body" style={{ transform: `scale(${scale})` }}>
          <div className="device device-framed" style={{ height: DEVICE_H }}>
            <Prototype key={`${active}-${run}`} scenario={active} chrome />
          </div>
        </div>
      </div>
    </div>
  )
}

function ScenarioPicker({ value, onPick }: { value: Scenario | null; onPick: (s: Scenario) => void }) {
  return (
    <div className="picker" role="radiogroup" aria-label="Scenario">
      <div className="picker-label">Scenario</div>
      {SCENARIOS.map((s) => (
        <button
          key={s.id}
          type="button"
          role="radio"
          aria-checked={value === s.id}
          className={`picker-option ${value === s.id ? 'is-active' : ''}`}
          onClick={() => onPick(s.id)}
        >
          <span className="picker-dot" />
          <span>
            <span className="picker-name">{s.label}</span>
            <span className="picker-hint">{s.hint}</span>
          </span>
        </button>
      ))}
    </div>
  )
}

function PhoneLanding({ onPick }: { onPick: (s: Scenario) => void }) {
  return (
    <div className="landing">
      <div className="panel-kicker">zk.money demo</div>
      <div className="panel-title">Onboarding</div>
      <ScenarioPicker value={null} onPick={onPick} />
      <p className="panel-note">
        Pick a scenario to start. To restart or switch, press and hold the top edge of the screen.
      </p>
    </div>
  )
}

function PhonePanel({
  scenario,
  onPick,
  onRestart,
  onClose,
}: {
  scenario: Scenario
  onPick: (s: Scenario) => void
  onRestart: () => void
  onClose: () => void
}) {
  return (
    <motion.div className="tool-overlay" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
      <div className="tool-sheet">
        <div className="tool-sheet-head">
          <div className="panel-kicker">Test controls</div>
          <button type="button" className="tool-link" onClick={onClose}>
            Close
          </button>
        </div>
        <ScenarioPicker value={scenario} onPick={onPick} />
        <button type="button" className="tool-button" onClick={onRestart}>
          Restart
        </button>
      </div>
    </motion.div>
  )
}

function LongPress({ onLongPress }: { onLongPress: () => void }) {
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  const start = () => {
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(onLongPress, 700)
  }
  const cancel = () => window.clearTimeout(timer.current)
  return (
    <div
      className="long-press-zone"
      onPointerDown={start}
      onPointerUp={cancel}
      onPointerLeave={cancel}
      onPointerCancel={cancel}
      onContextMenu={(e) => e.preventDefault()}
    />
  )
}

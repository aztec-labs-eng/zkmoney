import { useState } from "react"
import {
  devKnobs,
  resetAllPersistence,
  setNotificationsModalSeen,
  type DevKnobs,
} from "../mocks"
import { useApp } from "../state/app"

/**
 * Dev-only controls so every UI state is reachable without editing code (ULT-560 requirement).
 * Not part of the design; remove or gate behind an env flag before launch.
 */
export function DevPanel() {
  const app = useApp()
  const [open, setOpen] = useState(false)
  const [signOutResult, setSignOutResult] = useState("")
  const [waitlistResult, setWaitlistResult] = useState("")
  const [, bump] = useState(0)
  const rerender = () => bump((n) => n + 1)

  // The wallet reads admission from the database, so the toggle writes there first and only
  // mirrors it into client state once the write lands.
  const setWaitlist = async (granted: boolean) => {
    setWaitlistResult("")
    try {
      const res = await fetch("/api/dev/admission", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ granted }),
      })
      if (!res.ok) {
        setWaitlistResult(res.status === 401 ? "sign in first" : `failed (${res.status})`)
        return
      }
      app.setAdmissionStatus(granted ? "granted" : "queued")
    } catch {
      setWaitlistResult("failed (backend unreachable)")
    }
  }

  const signOut = async () => {
    try {
      const res = await fetch("/api/auth/sign-out", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      })
      if (!res.ok) {
        setSignOutResult(`failed (${res.status})`)
        return
      }
      // Reload clean: the boot session check finds no session, clears the
      // joined flag, and lands on the landing page.
      window.location.replace("/")
    } catch {
      setSignOutResult("failed (backend unreachable)")
    }
  }

  if (!open) {
    return (
      <button className="lcw-dev__toggle" onClick={() => setOpen(true)} title="Dev panel">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
          <path d="M12 1l9.5 5.5v11L12 23l-9.5-5.5v-11L12 1Zm0 2.311L4.5 7.653v8.694l7.5 4.342 7.5-4.342V7.653L12 3.311ZM12 16a4 4 0 1 1 0-8 4 4 0 0 1 0 8Zm0-2a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z" />
        </svg>
      </button>
    )
  }

  const knob = <K extends keyof DevKnobs>(key: K, value: DevKnobs[K]) => {
    devKnobs[key] = value
    rerender()
  }

  return (
    <div className="lcw-dev">
      <div className="lcw-dev__head">
        <b>Dev panel</b>
        <button onClick={() => setOpen(false)}>×</button>
      </div>

      <label>Screen</label>
      <div className="lcw-dev__row">
        {(["landing", "verified", "queue"] as const).map((screen) => (
          <button
            key={screen}
            className={app.screen === screen ? "is-active" : ""}
            onClick={() => {
              if (screen !== "landing" && !app.user) window.location.search = `?screen=${screen}`
              else app.setScreen(screen)
            }}
          >
            {screen}
          </button>
        ))}
      </div>

      <label>Next address lookup</label>
      <div className="lcw-dev__row">
        {(["auto", "not-found", "one-role", "two-roles"] as const).map((value) => (
          <button
            key={value}
            className={devKnobs.lookup === value ? "is-active" : ""}
            onClick={() => knob("lookup", value)}
          >
            {value}
          </button>
        ))}
      </div>

      <label>Waitlist</label>
      <div className="lcw-dev__row">
        {(
          [
            ["queued", "on waitlist"],
            ["granted", "off waitlist"],
          ] as const
        ).map(([status, label]) => (
          <button
            key={status}
            className={app.admissionStatus === status ? "is-active" : ""}
            onClick={() => void setWaitlist(status === "granted")}
          >
            {label}
          </button>
        ))}
        {waitlistResult && <span className="lcw-dev__note">{waitlistResult}</span>}
      </div>

      <label>Free-tag window</label>
      <div className="lcw-dev__row">
        {(["auto", "free", "expired"] as const).map((value) => (
          <button
            key={value}
            className={devKnobs.waiver === value ? "is-active" : ""}
            onClick={() => knob("waiver", value)}
          >
            {value}
          </button>
        ))}
      </div>
      <label>Next signature outcome</label>
      <div className="lcw-dev__row">
        {(["success", "already-claimed", "failure"] as const).map((value) => (
          <button
            key={value}
            className={devKnobs.sign === value ? "is-active" : ""}
            onClick={() => knob("sign", value)}
          >
            {value}
          </button>
        ))}
      </div>

      <label>Row states</label>
      <div className="lcw-dev__row">
        <button onClick={() => app.markRolesVerified(["past-zk-user"])}>zk verified</button>
        <button onClick={() => app.markRolesVerified(["aztec-sale"])}>aztec verified</button>
        <button onClick={app.markTagShared}>tag shared</button>
      </div>
      {/* Distinct numbers on purpose: swapped column wiring would show immediately. */}
      <div className="lcw-dev__row">
        <button onClick={() => app.devSetInviteCounts(0, 0)}>0 referrals</button>
        <button onClick={() => app.devSetInviteCounts(3, 2)}>3+2 referrals</button>
      </div>

      <label>Notifications modal</label>
      <div className="lcw-dev__row">
        <button
          onClick={() => {
            setNotificationsModalSeen(false)
            rerender()
          }}
        >
          re-arm auto-open
        </button>
        <button onClick={() => app.openFlow("notifications")}>open now</button>
      </div>

      <label>Backend session</label>
      <div className="lcw-dev__row">
        <button onClick={() => void signOut()}>sign out</button>
        {signOutResult && <span className="lcw-dev__note">{signOutResult}</span>}
      </div>

      <div className="lcw-dev__row">
        <button
          onClick={() => {
            resetAllPersistence()
            window.location.search = ""
          }}
        >
          reset everything
        </button>
      </div>
    </div>
  )
}

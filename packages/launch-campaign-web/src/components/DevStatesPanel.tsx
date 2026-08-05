import { useState } from "react"
import { devOverrides } from "../mocks"

const LINKS: Array<[string, string]> = [
  ["Landing", "?screen=landing"],
  ["Verified + share tag", "?screen=verified"],
  ["Queue (notifications auto-open)", "?screen=queue&notif=auto"],
  ["Queue (notifications seen)", "?screen=queue&notif=seen"],
  ["Queue — zk verified", "?screen=queue&zk=verified&notif=seen"],
  ["Queue — both verified", "?screen=queue&zk=verified&aztec=verified&notif=seen"],
  ["Queue — share completed", "?screen=queue&share=completed&notif=seen"],
  ["Queue — 5 friends joined", "?screen=queue&joined=5&notif=seen"],
  ["Queue — everything done", "?screen=queue&zk=verified&aztec=verified&share=completed&joined=5&notif=seen"],
  ["You're in", "?screen=in&notif=seen"],
]

/**
 * Dev-only harness (dev builds or ?dev=1): every state reachable without a backend — links for
 * screen/row states, override switches for the next lookup/sign outcome. Address-suffix rules in
 * src/mocks/ cover the same outcomes without the panel.
 */
export function DevStatesPanel() {
  const [open, setOpen] = useState(false)
  const [, bump] = useState(0)
  const set = (patch: Partial<typeof devOverrides>) => {
    Object.assign(devOverrides, patch)
    bump((n) => n + 1)
  }
  const keepDev = (query: string) => (window.location.search.includes("dev=1") ? `${query}&dev=1` : query)
  return (
    <div className="lc-dev">
      {open && (
        <div className="lc-dev__panel">
          <p className="lc-dev__heading">Screens & row states</p>
          {LINKS.map(([label, query]) => (
            <a key={query} href={keepDev(query)}>
              {label}
            </a>
          ))}
          <p className="lc-dev__heading">Next address lookup</p>
          <div className="lc-dev__row">
            {(["notFound", "one", "two"] as const).map((v) => (
              <button
                key={v}
                type="button"
                className={devOverrides.nextLookup === v ? "lc-dev__on" : ""}
                onClick={() => set({ nextLookup: devOverrides.nextLookup === v ? null : v })}
              >
                {v === "notFound" ? "not found" : v === "one" ? "1 role" : "2 roles"}
              </button>
            ))}
          </div>
          <p className="lc-dev__heading">Next signature</p>
          <div className="lc-dev__row">
            {(["verified", "failed", "alreadyClaimed"] as const).map((v) => (
              <button
                key={v}
                type="button"
                className={devOverrides.nextSign === v ? "lc-dev__on" : ""}
                onClick={() => set({ nextSign: devOverrides.nextSign === v ? null : v })}
              >
                {v === "verified" ? "ok" : v === "failed" ? "fail" : "claimed"}
              </button>
            ))}
          </div>
          <p className="lc-dev__heading">Persistence</p>
          <div className="lc-dev__row">
            <button
              type="button"
              onClick={() => {
                localStorage.clear()
                window.location.search = ""
              }}
            >
              reset all
            </button>
          </div>
        </div>
      )}
      <button type="button" className="lc-dev__toggle" onClick={() => setOpen((o) => !o)}>
        states
      </button>
    </div>
  )
}

import { useState } from "react"
import { clearNotificationsPromptSeen } from "../campaign/persistence"
import { ADDRESS_FIXTURES } from "../mocks"

interface Preset {
  label: string
  query: string
}

/** Every state the specs require to be reachable, as a link. Keep in sync with devHarness.ts. */
const PRESETS: readonly { group: string; items: readonly Preset[] }[] = [
  {
    group: "Screens",
    items: [
      { label: "Landing", query: "screen=landing" },
      // notifSeen=0 so Share and Skip always land on the first-arrival prompt, whatever earlier
      // clicks left in localStorage.
      { label: "You're on the list", query: "screen=onTheList&notifSeen=0" },
      { label: "Queue Actions", query: "screen=queue&notifSeen=1" },
    ],
  },
  {
    group: "Notifications",
    items: [
      { label: "Auto-opened (first arrival)", query: "screen=queue&notifSeen=0" },
      { label: "Manually reopened", query: "screen=queue&notifSeen=1&overlay=notifications" },
    ],
  },
  {
    group: "Row states",
    items: [
      { label: "All unverified", query: "screen=queue&notifSeen=1&verified=&shared=0&joined=0" },
      { label: "zk.money verified", query: "screen=queue&notifSeen=1&verified=pastZkMoney" },
      { label: "Aztec verified", query: "screen=queue&notifSeen=1&verified=aztecSale" },
      {
        label: "Both verified + shared",
        query: "screen=queue&notifSeen=1&verified=pastZkMoney,aztecSale&shared=1",
      },
    ],
  },
  {
    group: "Role lookup",
    items: [
      {
        label: "Not found",
        query: "screen=queue&notifSeen=1&overlay=verifyZkMoney&lookup=notFound",
      },
      { label: "One role", query: "screen=queue&notifSeen=1&overlay=verifyZkMoney&lookup=oneRole" },
      {
        label: "Two roles",
        query: "screen=queue&notifSeen=1&overlay=verifyZkMoney&lookup=twoRoles",
      },
      {
        label: "Aztec entry, two roles",
        query: "screen=queue&notifSeen=1&overlay=verifyAztec&lookup=twoRoles",
      },
    ],
  },
  {
    group: "Signature outcome",
    items: [
      {
        label: "Signature failed",
        query: "screen=queue&notifSeen=1&overlay=verifyZkMoney&lookup=oneRole&sign=signatureFailed",
      },
      {
        label: "Already claimed",
        query: "screen=queue&notifSeen=1&overlay=verifyZkMoney&lookup=oneRole&sign=alreadyClaimed",
      },
    ],
  },
  {
    group: "Share & invite",
    items: [
      { label: "Share your @tag", query: "screen=queue&notifSeen=1&overlay=shareTag" },
      { label: "Invite friends", query: "screen=queue&notifSeen=1&overlay=invite" },
    ],
  },
]

/** Shown in dev builds, or in any build with ?dev=1. */
export function DevPanel() {
  const [open, setOpen] = useState(false)

  if (!open)
    return (
      <button type="button" className="lc-dev__toggle" onClick={() => setOpen(true)}>
        states
      </button>
    )

  return (
    <aside className="lc-dev">
      <div className="lc-dev__bar">
        <strong>Test states</strong>
        <button type="button" onClick={() => setOpen(false)} aria-label="Hide test states">
          ×
        </button>
      </div>
      {PRESETS.map((section) => (
        <div key={section.group} className="lc-dev__group">
          <p className="lc-dev__groupTitle">{section.group}</p>
          {section.items.map((preset) => (
            <a key={preset.label} className="lc-dev__link" href={`?${preset.query}`}>
              {preset.label}
            </a>
          ))}
        </div>
      ))}
      <div className="lc-dev__group">
        <p className="lc-dev__groupTitle">Fixture addresses</p>
        {Object.entries(ADDRESS_FIXTURES).map(([name, fixture]) => (
          <button
            key={name}
            type="button"
            className="lc-dev__link"
            onClick={() => void navigator.clipboard?.writeText(fixture.address)}
            title={fixture.address}
          >
            copy {name}
          </button>
        ))}
      </div>
      <button
        type="button"
        className="lc-dev__link"
        onClick={() => {
          clearNotificationsPromptSeen()
          window.location.search = "?screen=queue"
        }}
      >
        Reset notifications prompt
      </button>
    </aside>
  )
}

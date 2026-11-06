/** Guards: B1–B4 list what holds the add, and each button goes where its sheet was entered from. */
import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, it, vi } from "vitest"

// Before any import evaluates the feature flags.
vi.hoisted(() => vi.stubEnv("VITE_BACKUP_PASSKEY_SETTINGS", "true"))

import { fmt } from "../../../src/lib/fmt"
import { formatDai } from "../../../src/features/backupPasskey/backupPasskeyCopy"
import {
  entryBlocks,
  type EntryConditions,
} from "../../../src/features/backupPasskey/backupPasskeyEntry"
import type {
  BackupActions,
  BackupKey,
  BackupScreen,
} from "../../../src/features/backupPasskey/backupScreen"
import { BlockedScreen } from "../../../src/features/backupPasskey/screens/BlockedScreen/BlockedScreen"
import blockedCopy from "../../../src/features/backupPasskey/screens/BlockedScreen/BlockedScreen.copy"
import { FirstPasskeyScreen } from "../../../src/features/backupPasskey/screens/FirstPasskeyScreen/FirstPasskeyScreen"
import firstCopy from "../../../src/features/backupPasskey/screens/FirstPasskeyScreen/FirstPasskeyScreen.copy"
import { UnavailableScreen } from "../../../src/features/backupPasskey/screens/UnavailableScreen/UnavailableScreen"
import unavailableCopy from "../../../src/features/backupPasskey/screens/UnavailableScreen/UnavailableScreen.copy"
import { UnreadableScreen } from "../../../src/features/backupPasskey/screens/UnreadableScreen/UnreadableScreen"
import unreadableCopy from "../../../src/features/backupPasskey/screens/UnreadableScreen/UnreadableScreen.copy"

const DAI = 10n ** 18n

const READY: EntryConditions = {
  sessionIsRoot: true,
  verified: true,
  registering: false,
  routeLive: true,
  savingsMoving: false,
  withdrawalInFlight: false,
  historicBalance: false,
  balance: 10n * DAI,
  fundingAmount: 2n * DAI,
  chunk: { kind: "fits" },
  plan: true,
  usesLeft: true,
}

const fakeActions = () =>
  ({
    add: vi.fn(),
    pick: vi.fn(),
    start: vi.fn(),
    approve: vi.fn(),
    fund: vi.fn(),
    approveMove: vi.fn(),
    retryMove: vi.fn(),
    check: vi.fn(),
    cancel: vi.fn(),
    recover: vi.fn(),
    finish: vi.fn(),
    dismiss: vi.fn(),
    retryRead: vi.fn(),
    act: vi.fn(),
  } satisfies BackupActions)

let root: Root | undefined
let container: HTMLDivElement

async function show(node: ReactNode) {
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => root!.render(node))
}

async function hide() {
  await act(async () => root?.unmount())
  root = undefined
  container?.remove()
}

afterEach(hide)

const text = () => container.textContent ?? ""
const button = (label: string) =>
  [...container.querySelectorAll("button")].find((b) => b.textContent === label)
const click = (label: string) => act(async () => button(label)!.click())

describe("B1, what holds the add", () => {
  it("lists every open item under the ticked registration, with a link where one clears it", async () => {
    const actions = fakeActions()
    const blocks = entryBlocks({
      ...READY,
      withdrawalInFlight: true,
      linkHold: { kind: "expiry", until: 2000 },
      balance: DAI,
    })
    await show(<BlockedScreen screen={{ id: "blocked", blocks }} actions={actions} />)
    expect(container.querySelectorAll(".zkm-checklist-row")).toHaveLength(4)
    expect(container.querySelectorAll(".zkm-checklist-row--muted")).toHaveLength(1)
    for (const line of [
      blockedCopy.registered.done,
      blockedCopy.withdrawal.label,
      blockedCopy.link.expiry.label,
      fmt(blockedCopy.balance.label, { need: formatDai(2n * DAI) }),
      fmt(blockedCopy.balance.detail, { have: formatDai(DAI) }),
    ])
      expect(text()).toContain(line)
    expect(text()).not.toContain(blockedCopy.savings.label)
    // A paylink that can only expire has nothing to open.
    expect(text()).not.toContain(blockedCopy.link.action)
    await click(blockedCopy.withdrawal.action)
    expect(actions.act).toHaveBeenCalledWith("activity")
    await click(blockedCopy.balance.action)
    expect(actions.act).toHaveBeenCalledWith("deposit")
    expect(button(blockedCopy.add)?.disabled).toBe(true)
  })

  it("leaves out the conditions that have sheets of their own", async () => {
    const blocks = entryBlocks({ ...READY, verified: false, routeLive: false })
    await show(<BlockedScreen screen={{ id: "blocked", blocks }} actions={fakeActions()} />)
    expect(container.querySelectorAll(".zkm-checklist-row")).toHaveLength(1)
    expect(text()).toContain(blockedCopy.registered.pending)
  })
})

describe("B2 and B4's Close", () => {
  const raised = { under: { id: "intro", links: 0 } } as const satisfies Partial<BackupScreen>

  it("goes back to the key list from A1, and to the step it was raised over", async () => {
    let actions = fakeActions()
    await show(<UnavailableScreen screen={{ id: "unavailable" }} actions={actions} />)
    await click(unavailableCopy.close)
    expect(actions.start).toHaveBeenCalledWith()
    await hide()

    actions = fakeActions()
    await show(<UnavailableScreen screen={{ id: "unavailable", ...raised }} actions={actions} />)
    await click(unavailableCopy.close)
    expect(actions.dismiss).toHaveBeenCalled()
    expect(actions.start).not.toHaveBeenCalled()
    await hide()

    actions = fakeActions()
    await show(
      <FirstPasskeyScreen screen={{ id: "firstPasskey", keys: [], ...raised }} actions={actions} />,
    )
    await click(firstCopy.close)
    expect(actions.dismiss).toHaveBeenCalled()
  })
})

describe("B3, a read that failed", () => {
  it("names what did not load and retries that read; only the add's read closes back", async () => {
    for (const read of ["keys", "records", "deps", "entry"] as const) {
      const actions = fakeActions()
      await show(<UnreadableScreen screen={{ id: "unreadable", read }} actions={actions} />)
      expect(text()).toContain(unreadableCopy.title[read])
      expect(text()).toContain(unreadableCopy.lead)
      await click(unreadableCopy.tryAgain)
      expect(actions.retryRead).toHaveBeenCalledWith(read)
      expect(Boolean(button(unreadableCopy.close))).toBe(read === "entry")
      await hide()
    }
  })
})

describe("B4, signed in with the backup", () => {
  const signUp: BackupKey = { pubkeyHex: "aa", role: "sign-up", signsHere: false, name: "Mac" }

  it("names the key to sign in with, and signs out", async () => {
    const actions = fakeActions()
    await show(
      <FirstPasskeyScreen screen={{ id: "firstPasskey", keys: [signUp] }} actions={actions} />,
    )
    expect(text()).toContain(fmt(firstCopy.needed.at, { where: "Mac" }))
    // A one-key account does not list the session's key.
    expect(text()).toContain(firstCopy.signedIn.plain)
    await click(firstCopy.signOut)
    expect(actions.act).toHaveBeenCalledWith("signOut")
  })

  it("names the backup signing here once the account lists it", async () => {
    const backup: BackupKey = { pubkeyHex: "bb", role: "backup", signsHere: true, provider: "P" }
    await show(
      <FirstPasskeyScreen
        screen={{ id: "firstPasskey", keys: [signUp, backup] }}
        actions={fakeActions()}
      />,
    )
    expect(text()).toContain(fmt(firstCopy.signedIn.at, { where: "P" }))
  })
})

/**
 * The Passkeys panel's row for a rotated wallet's previous account: the check it runs when asked,
 * what it says a check found, and the move it offers, retries and stops.
 */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { BackupRotationPhase, BackupRotationRecord } from "@obsidion/front-core"
import type {
  PreviousAccountState,
  PreviousMoveOutcome,
} from "../../../src/features/backupPasskey/previousAccountWatcher"

type MoveOptions = { cap?: bigint; signal?: AbortSignal }

const h = vi.hoisted(() => {
  const listeners = new Set<() => void>()
  const h = {
    state: { signs: false, moving: false } as PreviousAccountState,
    listeners,
    saved: undefined as string | undefined,
    rotations: [] as unknown,
    hideBal: false,
    check: vi.fn<(wallet: unknown) => Promise<boolean>>(),
    move: vi.fn<(opts: MoveOptions) => Promise<PreviousMoveOutcome>>(),
    watcher: {
      state: {
        get: () => h.state,
        subscribe: (listener: () => void) => {
          listeners.add(listener)
          return () => {
            listeners.delete(listener)
          }
        },
      },
      check: (wallet: unknown) => h.check(wallet),
      move: (opts: MoveOptions) => h.move(opts),
    },
  }
  return h
})

vi.mock("../../../src/features/backupPasskey/previousAccountWatcher", () => ({
  getPreviousAccountWatcher: () => h.watcher,
}))
vi.mock("../../../src/features/backupPasskey/previousAccountAddress", () => ({
  previousAccountAddress: { get: () => h.saved, subscribe: () => () => {} },
}))
vi.mock("../../../src/features/backupPasskey/backupRotationStore", () => ({
  useBackupRotations: () => h.rotations,
}))
vi.mock("../../../src/platform/session", async () => {
  const { fixed } = await import("@obsidion/front-core")
  const wallet = fixed("wallet", { wallet: true })
  return { useSession: () => ({ wallet }) }
})
vi.mock("../../../src/ui/prefs", () => ({ useHideBalances: () => [h.hideBal, () => {}] }))

import {
  PreviousAccountCheckRow,
  resetPreviousAccountRowForTests,
} from "../../../src/features/backupPasskey/PreviousAccountCheckRow"

const CENT = 10n ** 16n
const PREVIOUS = `0x${"0a".repeat(32)}`
const ELSEWHERE = `0x${"0b".repeat(32)}`
const main = (amount: bigint) => ({ kind: "main" as const, amount, dust: CENT })
const FOUND: PreviousAccountState = {
  address: PREVIOUS,
  holdings: [main(1234n * CENT)],
  signs: true,
  moving: false,
}

let host: HTMLDivElement
let root: Root

const publish = (patch: Partial<PreviousAccountState>) => {
  h.state = { ...h.state, ...patch }
  for (const listener of [...h.listeners]) listener()
}
const mount = () => act(async () => root.render(<PreviousAccountCheckRow />))
const row = () => host.querySelector('[data-testid="previous-account"]')?.textContent
const buttons = () => [...host.querySelectorAll("button")].map((b) => b.textContent)
const press = (label: string) =>
  act(async () => {
    ;[...host.querySelectorAll("button")].find((b) => b.textContent === label)!.click()
  })
/** A move that ends with `outcome`, published as the watcher does. */
const endsWith = (outcome: PreviousMoveOutcome) => async () => {
  publish({ moving: false, lastResult: outcome })
  return outcome
}
const rotation = (phase: BackupRotationPhase, source = PREVIOUS) =>
  ({
    owner: "0x01",
    phase,
    rotation: { builtOver: { l2Address: source } },
  } as unknown as BackupRotationRecord)

beforeEach(() => {
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  h.state = { ...FOUND }
  h.saved = undefined
  h.rotations = []
  h.hideBal = false
  h.listeners.clear()
  h.check.mockReset().mockResolvedValue(true)
  h.move.mockReset()
  resetPreviousAccountRowForTests()
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

describe("PreviousAccountCheckRow", () => {
  it("shows nothing on a wallet with no previous account", async () => {
    h.state = { signs: false, moving: false }
    await mount()
    expect(row()).toBeUndefined()
  })

  it("shows for the saved account before this session found it, and checks it when asked", async () => {
    h.state = { signs: false, moving: false }
    h.saved = PREVIOUS
    let end!: (complete: boolean) => void
    h.check.mockReturnValue(new Promise((resolve) => (end = resolve)))
    await mount()
    expect(row()).toContain("stay there until you move them")
    expect(buttons()).toEqual(["Check previous account"])

    await press("Check previous account")
    expect(h.check).toHaveBeenCalledWith({ wallet: true })
    expect(buttons()).toEqual(["Checking…"])

    await act(async () => {
      publish({ address: PREVIOUS, holdings: [main(CENT - 1n)], signs: true })
      end(true)
    })
    expect(row()).toContain("Nothing is on your previous account.")
    expect(buttons()).toEqual(["Check previous account"])
  })

  it("names Main's amount and Savings' value, masked while Home hides balances", async () => {
    h.state = {
      ...FOUND,
      holdings: [
        main(1234n * CENT),
        { kind: "savings", amount: 4n * CENT, dust: CENT, value: 500n * CENT },
      ],
    }
    await mount()
    expect(row()).toContain("Found on your previous account: $12.34 and $5.00 in Savings.")

    h.hideBal = true
    await mount()
    expect(row()).toContain("$•••••• and $•••••• in Savings")
    expect(row()).not.toContain("12.34")
  })

  it("names Savings without an amount while its shares have no price, and leaves out dust", async () => {
    h.state = {
      ...FOUND,
      holdings: [main(CENT - 1n), { kind: "savings", amount: 4n * CENT, dust: CENT }],
    }
    await mount()
    expect(row()).toContain("Found on your previous account: funds in Savings.")
  })

  it("offers Move them on a root session, shows the move, then the empty account", async () => {
    let finish!: (outcome: PreviousMoveOutcome) => void
    h.move.mockImplementation(() => {
      publish({ moving: true })
      return new Promise((resolve) => (finish = resolve))
    })
    await mount()
    expect(buttons()).toEqual(["Check previous account", "Move them"])

    await press("Move them")
    expect(h.move).toHaveBeenCalledTimes(1)
    expect(h.move.mock.calls[0]![0].cap).toBeUndefined()
    expect(row()).toContain("Moving your previous account's funds…")
    expect(buttons()).toEqual(["Check previous account"])
    expect(host.querySelector("button")!.disabled).toBe(true)

    await act(async () => {
      publish({ moving: false, holdings: [main(0n)], lastResult: { kind: "done" } })
      finish({ kind: "done" })
    })
    expect(row()).toContain("Nothing is on your previous account.")
  })

  it("offers no move on a session signed with the backup passkey", async () => {
    h.state = { ...FOUND, signs: false }
    await mount()
    expect(row()).toContain("Sign in with your first passkey to move them.")
    expect(buttons()).toEqual(["Check previous account"])
  })

  it("leaves the move to an unfinished rotation of this account, and to none of another's", async () => {
    h.rotations = [rotation("rerooted")]
    await mount()
    expect(row()).toContain("Your backup passkey is still being set up.")
    expect(buttons()).toEqual(["Check previous account"])

    h.rotations = [rotation("done"), rotation("rerooted", ELSEWHERE)]
    await mount()
    expect(buttons()).toEqual(["Check previous account", "Move them"])
  })

  it("offers no move while this device's rotations cannot be read", async () => {
    h.rotations = "unreadable"
    await mount()
    expect(row()).toContain("Found on your previous account: $12.34.")
    expect(buttons()).toEqual(["Check previous account"])
  })

  it("retries a spend refusal under half the refused amount, and stops after three", async () => {
    h.move.mockImplementation(endsWith({ kind: "refused", reason: "spend", amount: 800n * CENT }))
    await mount()
    await press("Move them")
    expect(row()).toContain("They could not be moved in one go.")

    await press("Try again")
    expect(h.move.mock.calls[1]![0].cap).toBe(400n * CENT)
    await press("Try again")
    expect(row()).toContain("They can't be moved from the wallet yet.")
    expect(buttons()).toEqual(["Check previous account"])
  })

  it("offers to try again after any other failed move", async () => {
    h.move.mockImplementation(endsWith({ kind: "failed", error: new Error("node down") }))
    await mount()
    await press("Move them")
    expect(row()).toContain("Could not move them.")
    expect(buttons()).toEqual(["Check previous account", "Try again"])
  })

  it("stops a move before its next prompt when the panel closes", async () => {
    h.move.mockImplementation(() => new Promise(() => {}))
    await mount()
    await press("Move them")
    const signal = h.move.mock.calls[0]![0].signal!
    expect(signal.aborted).toBe(false)

    await act(async () => root.unmount())
    expect(signal.aborted).toBe(true)
    root = createRoot(host)
  })
})

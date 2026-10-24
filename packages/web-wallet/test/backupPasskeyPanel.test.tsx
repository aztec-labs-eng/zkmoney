import { StrictMode, act, useEffect, useState } from "react"
import { createRoot, type Root } from "react-dom/client"
import { BackupRotationStore, type BackupRotationRecord } from "@obsidion/front-core"
import { afterEach, describe, expect, it, vi } from "vitest"

vi.mock("@obsidion/web-ds", () => ({
  PrimaryGradientButton: ({
    title,
    onClick,
    isLoading,
    isDisabled,
    testId,
  }: {
    title: string
    onClick?: () => void
    isLoading?: boolean
    isDisabled?: boolean
    testId?: string
  }) => (
    <button onClick={onClick} disabled={isLoading || isDisabled} data-testid={testId}>
      {title}
    </button>
  ),
  ConfirmationSheetDetailRow: ({ label, value }: { label: string; value: string }) => (
    <div data-row={label}>{value}</div>
  ),
}))

import { BackupPasskeyPanel } from "../src/features/backupPasskey/BackupPasskeyPanel"
import { moveRun, type BackupAddDeps } from "../src/features/backupPasskey/backupPasskeyAdd"
import {
  OWNER,
  createdRecord,
  makeBackupAddDeps,
  phaseLine,
  sent,
  signedRecord,
} from "./support/backupAdd"
import { MemoryStorage } from "./support/fakePasskeyCeremony"

/** Renders the panel over whatever the store holds, as the modal does. */
function Host({
  deps,
  onCancelled,
  onFinished,
}: {
  deps: BackupAddDeps
  onCancelled: () => void
  onFinished: () => void
}) {
  const [record, setRecord] = useState<BackupRotationRecord | null>(null)
  useEffect(() => {
    void deps.store.list().then((records) => setRecord(records[0] ?? null))
    return deps.store.onChanged((records) => setRecord(records[0] ?? null))
  }, [deps])
  return record ? (
    <BackupPasskeyPanel
      record={record}
      deps={deps}
      onCancelled={onCancelled}
      onFinished={onFinished}
    />
  ) : (
    <p data-testid="no-record" />
  )
}

let root: Root
let container: HTMLDivElement
const onCancelled = vi.fn()
const onFinished = vi.fn()

const flush = async (rounds = 1) => {
  for (let i = 0; i < rounds; i++) await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
}

async function mount(
  record: BackupRotationRecord,
  opts: Parameters<typeof makeBackupAddDeps>[0] = {},
  strict = false,
) {
  const made = makeBackupAddDeps(opts)
  await made.store.put(record)
  return render(made, strict)
}

/** Saves the record through one store and mounts over another on the same storage, as a reload does. */
async function reload(
  record: BackupRotationRecord,
  opts: Omit<NonNullable<Parameters<typeof makeBackupAddDeps>[0]>, "store"> = {},
) {
  const storage = opts.storage ?? new MemoryStorage()
  await new BackupRotationStore(storage).put(record)
  return render(makeBackupAddDeps({ ...opts, storage }), false)
}

/** Flushes until the stored record reaches `phase`, or gives up after `cap` rounds. */
async function untilPhase(store: BackupRotationStore, phase: string, cap = 40) {
  for (let i = 0; i < cap; i++) {
    if ((await store.get(OWNER))?.phase === phase) return
    await flush()
  }
}

async function render(made: ReturnType<typeof makeBackupAddDeps>, strict: boolean) {
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
  const host = <Host deps={made.deps} onCancelled={onCancelled} onFinished={onFinished} />
  await act(async () => {
    root.render(strict ? <StrictMode>{host}</StrictMode> : host)
  })
  await flush()
  return made
}

const text = () => container.textContent ?? ""
const button = (label: string) =>
  [...container.querySelectorAll("button")].find((b) => b.textContent === label)
const click = async (label: string) => {
  const b = button(label)
  if (!b) throw new Error(`no button ${label}`)
  await act(async () => b.click())
  await flush()
}
const current = () => container.querySelector('[aria-current="step"]')?.textContent
const steps = () =>
  [...container.querySelectorAll(".ww-backup__step")].map((li) =>
    li.className.includes("--done")
      ? "done"
      : li.className.includes("--current")
      ? "current"
      : "todo",
  )
const row = (label: string) => container.querySelector(`[data-row="${label}"]`)?.textContent

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.clearAllMocks()
})

describe("BackupPasskeyPanel", () => {
  it("walks a created attempt through approval, the Fund screen and the network to done", async () => {
    const { store } = await mount(createdRecord())
    expect(steps()).toEqual(["done", "current", "todo", "todo", "todo"])
    expect(current()).toContain("Approve the change")
    expect(button("Cancel")).toBeDefined()

    await click("Continue")
    await flush(2)
    expect(current()).toContain("Fund")
    expect(container.querySelector('[data-testid="backup-fund"]')).not.toBeNull()
    expect(text()).toContain(`0x2${"ab".repeat(31)}`)
    expect(row("Fees")).toBe("0.60 DAI")
    expect(row("You'll receive")).toBe("1.40 DAI")
    expect(row("Approvals")).toBe("1 now, then 2 to move your balance")
    expect(row("Takes")).toBe("Up to 40 minutes")
    expect(text()).toContain("You can close this tab while it waits.")
    expect(text()).toContain("You cannot cancel once the funding is sent.")
    expect(text()).toContain("The approval you gave stays usable until your account next changes.")

    await click("Fund and continue")
    await untilPhase(store, "done")
    expect(steps()).toEqual(["done", "done", "done", "done", "done"])
    expect(text()).toContain("Your backup passkey is ready.")
    expect(button("Cancel")).toBeUndefined()
    expect((await store.get(OWNER))?.phase).toBe("done")

    await click("Done")
    expect(onFinished).toHaveBeenCalledTimes(1)
    expect(await store.get(OWNER)).toBeNull()
    expect(container.querySelector('[data-testid="no-record"]')).not.toBeNull()
  })

  it("cancels a created attempt and tells the caller", async () => {
    const { store } = await mount(createdRecord())
    await click("Cancel")
    expect(onCancelled).toHaveBeenCalledTimes(1)
    expect(await store.get(OWNER)).toBeNull()
  })

  it("reopens at the Fund screen for a signed record, and parks a route that stopped paying", async () => {
    let paying = false
    await mount(signedRecord(), { quote: async () => (paying ? "ok" : "route") })
    await flush(2)
    expect(text()).toContain("The network is not paying for this right now.")
    expect(button("Check again")).toBeDefined()
    expect(button("Cancel")).toBeDefined()
    expect(container.querySelector('[data-testid="backup-fund"]')).toBeNull()
    paying = true
    await click("Check again")
    await flush(2)
    expect(container.querySelector('[data-testid="backup-fund"]')).not.toBeNull()
  })

  it("a parked route whose recheck fails says so, and the next recheck can still return it", async () => {
    const answers: (() => Promise<"ok" | "route">)[] = [
      async () => "route",
      async () => {
        throw new Error("rpc down")
      },
      async () => "ok",
    ]
    const { store } = await mount(signedRecord(), { quote: () => answers.shift()!() })
    await flush(2)
    expect(text()).toContain("The network is not paying for this right now.")
    await click("Check again")
    await flush(2)
    expect(text()).toContain("Could not check, try again")
    expect(text()).not.toContain("The network is not paying for this right now.")
    expect((await store.get(OWNER))?.attention).toBe("route")
    expect(button("Cancel")).toBeDefined()
    await click("Check again")
    await flush(2)
    expect(container.querySelector('[data-testid="backup-fund"]')).not.toBeNull()
  })

  it("keeps Cancel while the route check runs", async () => {
    await mount(signedRecord(), { quote: () => new Promise<"ok" | "route">(() => {}) })
    await flush(2)
    expect(text()).toContain("Checking…")
    expect(button("Cancel")).toBeDefined()
  })

  it("cancels a signed attempt whose route check could not complete", async () => {
    const { store } = await mount(signedRecord(), {
      quote: async () => {
        throw new Error("rpc down")
      },
    })
    await flush(2)
    expect(text()).toContain("Could not check, try again")
    await click("Cancel")
    expect(onCancelled).toHaveBeenCalledTimes(1)
    expect(await store.get(OWNER)).toBeNull()
  })

  it("reopens a funded attempt at the waiting step with no cancel", async () => {
    await mount(signedRecord({ phase: "funded", ...sent() }), {
      watch: () => new Promise(() => {}),
    })
    expect(current()).toContain("Waiting for the network")
    expect(button("Cancel")).toBeUndefined()
  })

  it("follows a reloaded funded attempt to done on its own, from whichever phase it was at", async () => {
    const resumable: Partial<BackupRotationRecord>[] = [
      { phase: "funded" },
      { phase: "swept" },
      { phase: "rerooted" },
      { phase: "moved", move: moveRun({ included: 1, total: 2 }, 1) },
    ]
    for (const at of resumable) {
      const { store } = await reload(signedRecord({ ...at, ...sent() }))
      await untilPhase(store, "done")
      const done = await store.get(OWNER)
      expect(done?.phase).toBe("done")
      expect(done?.backup.envelopeHex).toBeUndefined()
      expect(done?.rotation?.signature).toBeUndefined()
      expect(text()).toContain("Your backup passkey is ready.")
      await act(async () => root.unmount())
      container.remove()
    }
  })

  it("a stamped record reloaded before its send was confirmed waits, keeps the stamp and ends done", async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => (release = resolve))
    const realWatch = makeBackupAddDeps().deps.settlement.watch
    const { store } = await reload(signedRecord({ ...sent() }), {
      watch: async (record, onPhase, signal) => {
        await gate
        return realWatch(record, onPhase, signal)
      },
    })
    await flush(2)
    expect(container.querySelector('[data-testid="backup-fund"]')).toBeNull()
    expect(current()).toContain("Waiting for the network")
    expect(button("Cancel")).toBeUndefined()
    expect(await store.get(OWNER)).toMatchObject({ phase: "signed", ...sent() })
    release()
    await untilPhase(store, "done")
    expect((await store.get(OWNER))?.phase).toBe("done")
  })

  it("writes each phase once under StrictMode, where effects run twice", async () => {
    const store = new BackupRotationStore(new MemoryStorage())
    const seen: string[] = []
    store.onChanged(([r]) => {
      if (r) seen.push(phaseLine(r))
    })
    await mount(signedRecord({ phase: "funded", ...sent() }), { store }, true)
    await untilPhase(store, "done")
    expect(seen).toEqual(["funded", "swept", "rerooted", "moved 1/2", "moved 2/2", "done 2/2"])
    expect((await store.get(OWNER))?.phase).toBe("done")
  })

  it("a stamped record whose send may have gone out waits instead of offering the Fund screen", async () => {
    await mount(signedRecord({ ...sent() }), { watch: () => new Promise(() => {}) })
    expect(container.querySelector('[data-testid="backup-fund"]')).toBeNull()
    expect(current()).toContain("Waiting for the network")
    expect(button("Cancel")).toBeUndefined()
  })

  it("offers to retry a watch that failed", async () => {
    let attempts = 0
    const made = makeBackupAddDeps()
    const realWatch = made.deps.settlement.watch
    const { store } = await mount(signedRecord({ phase: "funded", ...sent() }), {
      watch: (record, onPhase, signal) => {
        attempts++
        if (attempts === 1) return Promise.reject(new Error("rpc down"))
        return realWatch(record, onPhase, signal)
      },
    })
    await flush(2)
    expect(container.querySelector('[data-testid="backup-error"]')?.textContent).toBe(
      "Could not check, try again",
    )
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[data-testid="backup-watch-retry"]')!.click(),
    )
    await untilPhase(store, "done")
    expect(attempts).toBe(2)
    expect((await store.get(OWNER))?.phase).toBe("done")
  })

  it("starts over from a conflict by dropping the record", async () => {
    const { store } = await mount(createdRecord({ phase: "conflict" }))
    await click("Start over")
    expect(onCancelled).toHaveBeenCalledTimes(1)
    expect(await store.get(OWNER)).toBeNull()
  })

  it("starts over from a damaged record nothing was sent for", async () => {
    const { store } = await mount(
      createdRecord({ phase: "attention", attention: "corrupt", suspended: "signed" }),
    )
    await click("Start over")
    expect(onCancelled).toHaveBeenCalledTimes(1)
    expect(await store.get(OWNER)).toBeNull()
  })

  it("shows the step's detail while the move runs", async () => {
    await mount(
      signedRecord({ phase: "moved", ...sent(), move: moveRun({ included: 1, total: 2 }, 1) }),
      { watch: () => new Promise(() => {}) },
    )
    expect(current()).toContain("Moving your balance (1 of 2).")
    expect(steps()).toEqual(["done", "done", "done", "done", "current"])
  })

  it("renders each attention reason with only its permitted actions", async () => {
    const cases: [BackupRotationRecord, string, string[]][] = [
      [
        createdRecord({
          phase: "attention",
          attention: "stranded",
          suspended: "funded",
          ...sent(),
        }),
        "Your funding is held at the deposit address. Nothing to do yet.",
        [],
      ],
      [
        createdRecord({ phase: "attention", attention: "corrupt", suspended: "funded", ...sent() }),
        "Keep this browser; support can recover it.",
        [],
      ],
      [
        createdRecord({ phase: "attention", attention: "corrupt", suspended: "signed" }),
        "This attempt's record is damaged.",
        ["Start over"],
      ],
      [
        createdRecord({ phase: "attention", attention: "move", suspended: "funded", ...sent() }),
        "It stays yours on your previous account.",
        [],
      ],
      [
        signedRecord({ phase: "attention", attention: "route", suspended: "funded", ...sent() }),
        "The network is not paying for this right now.",
        [],
      ],
      [
        createdRecord({ phase: "conflict" }),
        "Your passkeys changed on another device.",
        ["Start over"],
      ],
      [
        createdRecord({ phase: "conflict", ...sent() }),
        "Your passkeys changed on another device.",
        [],
      ],
    ]
    for (const [record, line, actions] of cases) {
      await mount(record)
      expect(text()).toContain(line)
      expect([...container.querySelectorAll("button")].map((b) => b.textContent)).toEqual(actions)
      expect(container.querySelector('[aria-current="step"]')).toBeNull()
      await act(async () => root.unmount())
      container.remove()
    }
    await mount(createdRecord())
  })

  it("shows an inline error when a step fails and keeps the record", async () => {
    const { store } = await mount(createdRecord())
    const deps = (await store.list())[0]
    expect(deps).toBeDefined()
    await act(async () => root.unmount())
    container.remove()
    const made = await mount(createdRecord(), {
      quote: async () => {
        throw new Error("rpc down")
      },
    })
    made.deps.steps.sign = async () => {
      throw new Error("declined")
    }
    await click("Continue")
    expect(container.querySelector('[data-testid="backup-error"]')?.textContent).toBe(
      "Could not check, try again",
    )
    expect((await made.store.get(OWNER))?.phase).toBe("created")
  })
})

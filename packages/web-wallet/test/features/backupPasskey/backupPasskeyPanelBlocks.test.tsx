/**
 * The backup panel where a retry cannot pass: an account another device changed before the
 * approval, and a session signed in with the backup passkey. Neither offers an action that fails
 * the same way again.
 */
import { act } from "react"
import { createRoot } from "react-dom/client"
import type { Root } from "react-dom/client"
import { createPace } from "@obsidion/core/cadence"
import { RootPasskeyRequiredError } from "@obsidion/front-core"
import type { BackupRotationRecord } from "@obsidion/front-core"
import { AccountRecordMismatchError, BackupSetConflictError } from "@obsidion/sdk"
import { afterEach, describe, expect, it, vi } from "vitest"
import { BackupPasskeyPanel } from "../../../src/features/backupPasskey/BackupPasskeyPanel"
import { panelCopy } from "../../../src/features/backupPasskey/backupPasskeyCopy"
import { getRotationDriver } from "../../../src/features/backupPasskey/rotationDrive"
import { closeSession } from "../../../src/session/session"
import { createdRecord, makeFlowDeps, sent, signedRecord, word } from "../../support/backupAdd"
import { openTestSession } from "../../support/session"

// The design system's buttons measure themselves; jsdom has no ResizeObserver.
vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
)

let root: Root
let container: HTMLDivElement
const onCancelled = vi.fn()

const flush = async (rounds = 1) => {
  for (let i = 0; i < rounds; i++) await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
}

/** Renders the panel over `record`, with the session's driver over the test's store. */
async function mount(record: BackupRotationRecord, made = makeFlowDeps()) {
  await made.store.put(record)
  openTestSession()
  getRotationDriver().start({
    store: made.store,
    deps: async () => made.deps,
    owns: () => true,
    pollMs: 0,
    pace: createPace(),
  })
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => {
    root.render(
      <BackupPasskeyPanel
        record={record}
        deps={made.deps}
        onCancelled={onCancelled}
        onFinished={() => {}}
      />,
    )
  })
  await flush()
  return made
}

// The panel's secondary actions are glass capsules with the button role, not <button>s.
const controls = () => [...container.querySelectorAll<HTMLElement>('button, [role="button"]')]
const buttons = () => controls().map((b) => b.textContent)
const press = async (button: HTMLElement | undefined) => {
  await act(async () => button!.click())
  await flush()
}
const approve = () => press(container.querySelector<HTMLElement>('[data-testid="backup-approve"]')!)
const cancel = () => press(controls().find((b) => b.textContent === panelCopy.cancel))
const errorText = () => container.querySelector('[data-testid="backup-error"]')?.textContent
const detail = () => container.querySelector(".ww-backup__detail")

afterEach(async () => {
  getRotationDriver().stop()
  await act(async () => root.unmount())
  container.remove()
  closeSession()
  vi.clearAllMocks()
})

describe("BackupPasskeyPanel where a retry cannot pass", () => {
  it.each([
    ["record", new AccountRecordMismatchError({ l2Address: "0x01", rollupVersion: 1n }, undefined)],
    ["keys", new BackupSetConflictError("the keys are not the root key alone", [], [])],
  ])("offers only Cancel when the account's %s changed on another device", async (_, changed) => {
    const made = await mount(createdRecord())
    vi.mocked(made.deps.prepare).mockRejectedValueOnce(changed)
    expect(detail()).not.toBeNull()
    await approve()
    expect(errorText()).toBe(panelCopy.changedElsewhere)
    expect(detail()).toBeNull()
    expect(buttons()).toEqual([panelCopy.cancel])

    let removed!: () => void
    const removeIf = made.store.removeIf.bind(made.store)
    vi.spyOn(made.store, "removeIf").mockImplementationOnce(async (...args) => {
      await new Promise<void>((resolve) => (removed = resolve))
      return removeIf(...args)
    })
    await cancel()
    expect(buttons()).toEqual([panelCopy.cancel])
    removed()
    await flush()
    expect(onCancelled).toHaveBeenCalledOnce()
  })

  it("asks a backup-passkey session for the first passkey, with no retry or poll", async () => {
    const made = makeFlowDeps()
    made.deps.move.shape = vi.fn(async () => {
      throw new RootPasskeyRequiredError()
    })
    await mount(
      signedRecord({
        phase: "rerooted",
        ...sent(5, { outcome: "swept" }),
        sweep: { index: "1", blockHash: word(0x90), credited: "1400" },
      }),
      made,
    )
    await flush(5)
    expect(errorText()).toBe(panelCopy.firstPasskey)
    expect(buttons()).not.toContain(panelCopy.tryAgain)
    expect(made.deps.move.shape).toHaveBeenCalledOnce()
  })
})

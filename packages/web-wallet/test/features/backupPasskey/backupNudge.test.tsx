/**
 * Guards: Home's backup card shows only a saved add's step, never a one-passkey account's, and
 * hides while a saved add does not read.
 */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

// Before any import evaluates the feature flags.
vi.hoisted(() => vi.stubEnv("VITE_BACKUP_PASSKEY_SETTINGS", "true"))

import { BackupNudge } from "../../../src/features/backupPasskey/BackupNudge/BackupNudge"
import { WebPasskeyIdentityMap } from "../../../src/platform/auth/WebPasskeyIdentityMap"
import { memoryBackend } from "@obsidion/front-core"
import { balancesOf } from "../../support/balances"
import { OWNER, sent, signedRecord, testRotations } from "../../support/backupAdd"
import { seedDeviceKeys, testCore } from "../../support/page"
import { openTestSession } from "../../support/session"

const KEY = "ab".repeat(64)
const DOLLAR = 10n ** 18n

describe("BackupNudge", () => {
  let root: Root | undefined
  let container: HTMLDivElement

  /** A session on the account's only passkey, one that lives on one device. */
  async function signIn() {
    const map = new WebPasskeyIdentityMap(testCore().database, "localhost")
    await map.upsert({
      credentialId: "cred",
      l2Address: "0xacct",
      pubkey: KEY,
      isMskRoot: true,
      backupEligible: false,
    })
    await seedDeviceKeys({ credentialId: "cred" })
  }

  /** A session over `backend`, the account's database. */
  const open = (backend = memoryBackend()) =>
    openTestSession({
      backupRotations: testRotations(backend),
      balances: balancesOf({ main: 150n * DOLLAR, known: true, readThisSession: true }),
    })

  async function show() {
    await act(async () => root?.unmount())
    container?.remove()
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => root!.render(<BackupNudge />))
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
  }

  const card = () => container.querySelector('[data-testid="backup-nudge"]')

  beforeEach(() => {
    localStorage.clear()
  })

  afterEach(async () => {
    await act(async () => root?.unmount())
    container?.remove()
  })

  it("shows a one-passkey account with funds no card", async () => {
    await signIn()
    open()
    await show()
    expect(card()).toBeNull()
  })

  it("stays hidden while a saved add does not read, never reading it as none", async () => {
    await signIn()
    const backend = memoryBackend()
    backend.entries.set(
      `acct/backupRotations/${OWNER.toLowerCase()}`,
      JSON.stringify({ ...signedRecord(), phase: "typo" }),
    )
    open(backend)
    await show()
    expect(card()).toBeNull()
  })

  it("shows a saved add's card at its step, which can't be put off", async () => {
    await signIn()
    const saved = [
      [signedRecord(), "resume"],
      [signedRecord({ phase: "funded", ...sent() }), "adding"],
    ] as const
    for (const [record, kind] of saved) {
      const backend = memoryBackend()
      await testRotations(backend).put(record)
      open(backend)
      await show()
      expect(card()?.getAttribute("data-kind")).toBe(kind)
      expect(card()?.querySelector(".zkm-nudge-card__dismiss")).toBeNull()
      // Only the step's title is announced, never the network card's countdown.
      expect(card()?.getAttribute("aria-live")).toBeNull()
      expect(card()?.querySelectorAll("[aria-live]")).toHaveLength(1)
    }
  })
})

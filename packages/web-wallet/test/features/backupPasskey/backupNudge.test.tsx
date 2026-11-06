/** Guards: Home's backup card hides while a saved add does not read, and its Not now is saved. */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

// Before any import evaluates the feature flags.
vi.hoisted(() => vi.stubEnv("VITE_BACKUP_PASSKEY_SETTINGS", "true"))

import { HomeBackupNudge } from "../../../src/features/backupPasskey/BackupNudge/BackupNudge"
import { backupSeenOnChain } from "../../../src/features/backupPasskey/backupReminder"
import { WebPasskeyIdentityMap } from "../../../src/platform/auth/WebPasskeyIdentityMap"
import { createBackupNudges, memoryBackend, openDatabase } from "@obsidion/front-core"
import { balancesOf } from "../../support/balances"
import { OWNER, signedRecord, testRotations } from "../../support/backupAdd"
import { seedDeviceKeys, testCore } from "../../support/page"
import { openTestSession } from "../../support/session"

const KEY = "ab".repeat(64)
const DOLLAR = 10n ** 18n

describe("HomeBackupNudge", () => {
  let root: Root | undefined
  let container: HTMLDivElement

  /** A session on a passkey that may sync, the account's only one. */
  async function signIn() {
    const map = new WebPasskeyIdentityMap(testCore().database, "localhost")
    await map.upsert({
      credentialId: "cred",
      l2Address: "0xacct",
      pubkey: KEY,
      isMskRoot: true,
      backupEligible: true,
    })
    await seedDeviceKeys({ credentialId: "cred" })
  }

  /** A session over `backend`, the account's database. */
  const open = (backend = memoryBackend()) =>
    openTestSession({
      backupRotations: testRotations(backend),
      backupNudges: createBackupNudges({ db: openDatabase(backend) }),
      balances: balancesOf({ main: 150n * DOLLAR, known: true, live: true }),
    })

  async function show() {
    await act(async () => root?.unmount())
    container?.remove()
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => root!.render(<HomeBackupNudge />))
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
  }

  const card = () => container.querySelector('[data-testid="backup-nudge"]')

  beforeEach(async () => {
    localStorage.clear()
    backupSeenOnChain.set(false)
    await signIn()
  })

  afterEach(async () => {
    await act(async () => root?.unmount())
    container?.remove()
  })

  it("stays hidden while a saved add does not read, never reading it as none", async () => {
    open()
    await show()
    expect(card()).not.toBeNull()

    const backend = memoryBackend()
    backend.entries.set(
      `acct/backupRotations/${OWNER.toLowerCase()}`,
      JSON.stringify({ ...signedRecord(), phase: "typo" }),
    )
    open(backend)
    await show()
    expect(card()).toBeNull()
  })

  it("keeps the balance card put off in the next session", async () => {
    const backend = memoryBackend()
    open(backend)
    await show()
    const dismiss = card()?.querySelector(".zkm-nudge-card__dismiss")
    await act(async () => (dismiss as HTMLButtonElement).click())
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
    expect(card()).toBeNull()

    open(backend)
    await show()
    expect(card()).toBeNull()
  })
})

/** Guards: Home's backup reminder stays hidden while a saved add does not read. */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

// Before any import evaluates the feature flags.
vi.hoisted(() => vi.stubEnv("VITE_BACKUP_PASSKEY_SETTINGS", "true"))

import { BackupReminderLine } from "../../../src/features/backupPasskey/BackupReminderLine/BackupReminderLine"
import {
  backupReminderDismissed,
  backupSeenOnChain,
} from "../../../src/features/backupPasskey/backupReminder"
import { WebPasskeyIdentityMap } from "../../../src/platform/auth/WebPasskeyIdentityMap"
import { memoryBackend, type BackupRotations } from "@obsidion/front-core"
import { OWNER, signedRecord, testRotations } from "../../support/backupAdd"
import { seedDeviceKeys, testCore } from "../../support/page"
import { openTestSession } from "../../support/session"

const KEY = "ab".repeat(64)

describe("BackupReminderLine", () => {
  let root: Root | undefined
  let container: HTMLDivElement
  let rotations: BackupRotations

  /** A session on a passkey with `flag`; `passkeySet` names the account's keys. */
  async function session(flag: boolean, passkeySet?: string[], credentialId = "cred") {
    const map = new WebPasskeyIdentityMap(testCore().database, "localhost")
    await map.upsert({
      credentialId,
      l2Address: "0xacct",
      pubkey: KEY,
      isMskRoot: true,
      backupEligible: flag,
      ...(passkeySet ? { passkeySet } : {}),
    })
    await seedDeviceKeys({ credentialId })
  }

  async function show() {
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => root!.render(<BackupReminderLine />))
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
  }

  const line = () => container.querySelector('[data-testid="backup-reminder-line"]')

  beforeEach(() => {
    localStorage.clear()
    rotations = testRotations()
    openTestSession({ backupRotations: rotations })
    backupReminderDismissed.set(false)
    backupSeenOnChain.set(false)
  })

  afterEach(async () => {
    await act(async () => root?.unmount())
    container?.remove()
  })

  it("stays hidden while a saved add does not read, never reading it as none", async () => {
    await session(false)
    const backend = memoryBackend()
    backend.entries.set(
      `acct/backupRotations/${OWNER.toLowerCase()}`,
      JSON.stringify({ ...signedRecord(), phase: "typo" }),
    )
    openTestSession({ backupRotations: testRotations(backend) })
    await show()
    expect(line()).toBeNull()
  })
})

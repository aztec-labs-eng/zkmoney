// @vitest-environment node
/** The Passkeys sheet's key list, and its screen for an add the wallet refused before any prompt. */
import { WalletError } from "@obsidion/core/errors"
import type { AllowanceSnapshot } from "@obsidion/front-core/headless"
import { describe, expect, it } from "vitest"
import {
  selectBackupScreen,
  type BackupDevice,
  type BackupScreenPasskey,
} from "../../../src/flows/backupPasskey/backupScreen"
import type { EntryFacts } from "../../../src/flows/backupPasskey/backupPasskeyFacts"

const DAI = 10n ** 18n
/** The browser's user agent, as read. */
const DEVICE: BackupDevice = {
  osFamily: "macos",
  osVersionReported: "15",
  browserFamily: "chrome",
  browserVersionReported: "140",
}
/** No passkey failure: a coded refusal reads none. */
const PASSKEY: BackupScreenPasskey = {
  isCancelled: () => false,
  written: () => false,
  backupRefusal: () => undefined,
  providerName: () => undefined,
}
const READY: AllowanceSnapshot = {
  status: "ready",
  read: {
    fpcAddress: "0x1",
    railId: 0,
    payer: "0x2",
    allowance: { subscribed: true, uses: 10, maxTx: 10, refillPeriod: 0 },
  },
  state: { kind: "available", available: 10, renews: false },
  refreshing: false,
}
/** Facts under which nothing but the upgrade holds the add. */
const FACTS: EntryFacts = {
  routeLive: true,
  balance: 10n * DAI,
  fundingAmount: 2n * DAI,
  credited: (14n * DAI) / 10n,
  chunk: { kind: "fits" },
  fits: (amount) => amount <= 10n * DAI,
  plan: true,
  moves: 2,
  savingsMoving: false,
  withdrawalInFlight: false,
  links: 1,
  historicBalance: false,
  upgradeUnfinished: true,
}

describe("an add refused on an unfinished upgrade", () => {
  it("shows the entry's upgrade row", () => {
    const screen = selectBackupScreen({
      keys: { keys: [{ pubkeyHex: "aa", role: "sign-up", signsHere: true }], count: 1 },
      saved: null,
      deps: "ready",
      passkey: PASSKEY,
      addable: true,
      laptop: false,
      busy: false,
      cancelled: false,
      now: 0,
      entry: {
        allowance: READY,
        facts: FACTS,
        railFailed: false,
        registering: false,
        device: DEVICE,
      },
      start: "intro",
      failure: { error: new WalletError("backupPasskey.upgradeUnfinished"), step: "add" },
    })
    expect(screen).toEqual({
      id: "blocked",
      blocks: expect.arrayContaining([{ id: "upgrade", done: false, action: "migration" }]),
    })
  })
})

describe("the key list", () => {
  it("counts every key the chain lists, a row that did not decode included", () => {
    const screen = selectBackupScreen({
      keys: { keys: [{ pubkeyHex: "aa", role: "sign-up", signsHere: true }], count: 2 },
      saved: null,
      deps: "ready",
      passkey: PASSKEY,
      addable: true,
      laptop: false,
      busy: false,
      cancelled: false,
      now: 0,
    })
    expect(screen).toMatchObject({ id: "keys", count: 2 })
  })
})

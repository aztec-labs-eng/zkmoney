// The add's screen as the app reads it: the shared screen in the protocol's words and amounts.
import { WalletError } from "@obsidion/core/errors"
import type { BackupScreen } from "@obsidion/wallet-features/flows/backupPasskey/backupScreen"
import { describe, expect, it } from "vitest"
import { keyAddView } from "../src/app/keyAddView"

const DAI = 10n ** 18n
const tracker = {
  progress: { step: 2 as const, stage: "sign" as const },
  busy: false,
  checking: false,
  canCancel: true,
}

describe("keyAddView", () => {
  it("shows the account's keys, with whether this phone may make a phone key", () => {
    const keys = {
      id: "keys",
      keys: [],
      count: 1,
      add: { kind: "none" },
      busy: false,
      cancelled: false,
    } satisfies BackupScreen
    expect(keyAddView(keys, true)).toEqual({
      screen: "keys",
      count: 1,
      phoneKey: true,
      checking: false,
      busy: false,
    })
    expect(keyAddView({ ...keys, starting: true }, false)).toMatchObject({
      phoneKey: false,
      checking: true,
    })
  })

  it("prices the intro's fee in cents: what the funding sends and doesn't credit back", () => {
    const intro = {
      id: "intro",
      links: 1,
      cost: { funding: { sent: DAI / 2n, credited: 0n }, fixed: 0n },
      eta: 2_400,
      picker: false,
      busy: false,
    } satisfies BackupScreen
    expect(keyAddView(intro, true)).toEqual({
      screen: "intro",
      seconds: 2_400,
      fee: { atomic: "50", decimals: 2 },
      links: 1,
      busy: false,
    })
  })

  it("holds the add on a short balance, in Main's units", () => {
    expect(keyAddView({ id: "lowBalance", need: DAI, have: 0n }, true)).toEqual({
      screen: "held",
      holds: [
        {
          kind: "balance",
          need: { atomic: DAI.toString(), decimals: 18 },
          have: { atomic: "0", decimals: 18 },
        },
      ],
    })
  })

  it("asks to approve, then to pay what the funding costs, then to approve the move's next part", () => {
    expect(keyAddView({ id: "approve", ...tracker }, true, "phoneKey")).toMatchObject({
      screen: "tracker",
      step: 2,
      key: "phoneKey",
      ask: "approve",
    })
    const published = { ...tracker, progress: { step: 2, stage: "publish" } } as const
    expect(keyAddView({ id: "approve", ...published }, true)).not.toHaveProperty("ask")
    const plan = { fundingAmount: ((DAI * 48n) / 100n).toString(), credited: "0" }
    const pay = { plan } as never
    expect(keyAddView({ id: "approve", pay, ...published }, true)).toMatchObject({
      ask: "fund",
      due: { atomic: "48", decimals: 2 },
    })
    const finish = {
      id: "finish",
      ask: "approve",
      approving: true,
      declined: false,
      paused: false,
      linkExpiring: false,
      ...tracker,
      progress: { step: 4, stage: "moving" },
    } satisfies BackupScreen
    expect(keyAddView(finish, true)).toMatchObject({ step: 4, ask: "move", busy: true })
    expect(keyAddView({ ...finish, ask: "retry", approving: false }, true)).toMatchObject({
      ask: "retry",
      busy: false,
    })
  })

  it("words a failure by its kind, its step, what it charged and its code, with the web's buttons", () => {
    const error = new WalletError("aborted", "closed")
    const failed = {
      id: "failed",
      failure: { kind: "declined", step: "fund", charged: "nothing", leftover: false, error },
      canCancel: true,
      busy: false,
      checking: false,
    } satisfies BackupScreen
    expect(keyAddView(failed, true)).toEqual({
      screen: "failed",
      failure: { kind: "declined", step: "fund", charged: false, code: "aborted" },
      sheet: "closed",
      primary: "retry",
      secondary: "cancel",
      canCancel: true,
      busy: false,
    })
    const route = { ...failed, failure: { kind: "route", charged: "nothing", leftover: false } }
    expect(keyAddView(route as BackupScreen, true)).toMatchObject({
      sheet: "fees",
      primary: "check",
      secondary: "cancel",
    })
  })

  it("gives a failure the id its report goes under, when it is a fault to report", () => {
    const error = new Error("no route")
    const failed = {
      id: "failed",
      failure: { kind: "unknown", step: "approve", charged: "nothing", leftover: false, error },
      canCancel: true,
      busy: false,
      checking: false,
    } satisfies BackupScreen
    const reported = keyAddView(failed, true, "phoneKey", (e) => (e === error ? "r1" : undefined))
    expect(reported).toMatchObject({
      sheet: "failed",
      secondary: "report",
      key: "phoneKey",
      failure: { report: "r1" },
    })
    expect(keyAddView(failed, true)).not.toHaveProperty("failure.report")
  })
})

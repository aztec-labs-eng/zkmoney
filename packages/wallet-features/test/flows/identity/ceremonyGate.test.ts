/**
 * The ceremony gate runs headless over the passkey policy a front hands it: a phone's sign-in goes
 * straight to the ceremony, a laptop's holds its sheet until the tap, a creation asks the browser first and
 * is refused where no phone is reachable, and a cancel or the screen's end ends a held call as a cancel.
 */
import { describe, expect, it } from "vitest"
import { memoryStore, type PasskeyPolicy } from "@obsidion/front-core/headless"
import {
  isGateCancelled,
  openCeremonyGate,
  type GateSession,
} from "../../../src/flows/identity/ceremonyGate"

const unreachable = new Error("no phone in reach")
const passkey: PasskeyPolicy = {
  unprobed: { reach: "unknown", creation: { local: false } },
  mayStartLaptopCeremony: (reach) => reach !== "unreachable",
  phoneUnreachable: () => unreachable,
  routeForChoice: (choice) => (choice === "computer" ? "this-device" : "phone"),
  sheetOptions: ({ preferred }) => ({
    options: [
      { id: "computer", supported: ["Apple"] },
      { id: "phone", supported: ["Apple", "Google"] },
    ],
    selected: preferred ?? "computer",
  }),
  isCancelled: () => false,
  isRefusal: (_error): _error is Error => false,
  passkeyTelemetry: {
    begin: () => {
      throw new Error("the gate begins no passkey attempt")
    },
  },
  backupPasskeyOutcomeFor: () => "failed",
  written: () => false,
  backupRefusal: () => undefined,
  securityKeyWithoutPrf: () => false,
  sameManagerRefused: () => false,
  base64Url: () => "",
  rename: () => {},
  providerName: () => undefined,
  isPhysicalOnly: () => false,
  onLaptop: () => false,
  onWindows: () => false,
  extension: () => "none",
  macCopyMayBeWrong: () => false,
  inAppRefusal: () => undefined,
  blockedPrompt: () => false,
  noPrfManager: () => undefined,
  appleRefusedHere: () => false,
  keyChoices: () => undefined,
  ambiguousPasskey: () => new Error("ambiguous"),
  noWalletForPasskey: () => new Error("no wallet"),
  noCredential: () => false,
  onPhone: () => false,
  supported: () => true,
}

/** The gate's session on a laptop or a phone, whose browser answers `reach`. */
const session =
  (onLaptop: boolean, reach = "reachable"): (() => GateSession) =>
  () => ({
    auth: {
      probePhoneReach: async () => reach,
      probeLaptopCreation: async () => ({ local: true }),
    },
    device: memoryStore({ localRefusals: 0 }).readonly,
    page: { platform: { passkey: { ...passkey, onLaptop: () => onLaptop } } },
  })

const settled = () => new Promise((resolve) => setTimeout(resolve, 0))

describe("the ceremony gate", () => {
  it("hands a phone's sign-in its attempt at once", async () => {
    const machine = openCeremonyGate(session(false))
    const result = await machine.gate()
    expect(result.signal.aborted).toBe(false)
    expect(machine.state.get()).toEqual({ kind: "idle" })
  })

  it("holds a laptop's sign-in on its sheet until the tap", async () => {
    const machine = openCeremonyGate(session(true))
    const call = machine.gate()
    await settled()
    const held = machine.state.get()
    expect(held).toMatchObject({ kind: "awaiting-action", prompt: "sign-in" })
    if (held.kind === "awaiting-action") held.proceed()
    const result = await call
    expect(result.route).toBeUndefined()
    expect(machine.state.get()).toEqual({ kind: "idle" })
  })

  it("asks the browser before a creation, and routes the option the user picked", async () => {
    const machine = openCeremonyGate(session(true))
    const call = machine.gate({ purpose: "create" })
    await settled()
    const held = machine.state.get()
    expect(held).toMatchObject({
      kind: "awaiting-action",
      prompt: "phone-steps",
      reach: "reachable",
      creation: { local: true },
    })
    if (held.kind === "awaiting-action") held.proceed("phone")
    await expect(call).resolves.toMatchObject({
      choice: "phone",
      route: "phone",
      reach: "reachable",
      creation: { local: true },
    })
  })

  it("refuses a laptop's creation with the front's error where no phone is reachable", async () => {
    const machine = openCeremonyGate(session(true, "unreachable"))
    await expect(machine.gate({ purpose: "create" })).rejects.toBe(unreachable)
    expect(machine.state.get()).toEqual({ kind: "idle" })
  })

  it("ends a held call as a cancel, and aborts its attempt, on the user's cancel", async () => {
    const machine = openCeremonyGate(session(true))
    const call = machine.gate()
    await settled()
    machine.cancel()
    await expect(call).rejects.toSatisfy(isGateCancelled)
    expect(machine.state.get()).toEqual({ kind: "idle" })
  })

  it("drops a held sheet when its showing ends, and a tap it held resolves into nothing", async () => {
    const machine = openCeremonyGate(session(true))
    const showing = new AbortController()
    machine.start(showing.signal)
    const sheet = machine.gate({ purpose: "create" })
    await settled()
    showing.abort()
    await expect(sheet).rejects.toSatisfy(isGateCancelled)
    expect(machine.state.get()).toEqual({ kind: "idle" })

    const next = new AbortController()
    machine.start(next.signal)
    const tapped = machine.gate()
    await settled()
    const held = machine.state.get()
    if (held.kind !== "awaiting-action") throw new Error("expected the sheet")
    held.proceed()
    next.abort()
    await expect(tapped).rejects.toSatisfy(isGateCancelled)
  })

  it("resolves a tap the showing held into a replay's showing", async () => {
    const machine = openCeremonyGate(session(true))
    const first = new AbortController()
    machine.start(first.signal)
    const tapped = machine.gate()
    await settled()
    const held = machine.state.get()
    if (held.kind !== "awaiting-action") throw new Error("expected the sheet")
    held.proceed()
    first.abort()
    machine.start(new AbortController().signal)
    expect((await tapped).signal.aborted).toBe(false)
  })
})

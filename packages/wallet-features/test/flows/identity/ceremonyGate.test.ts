/**
 * The ceremony gate runs headless over the passkey policy a front hands it: a phone's sign-in goes
 * straight to the ceremony, a laptop's holds its sheet until the tap, a creation asks the browser first and
 * is refused where no phone is reachable, and a cancel or an unmount ends a held call as a cancel.
 */
import { describe, expect, it } from "vitest"
import type { PasskeyPolicy } from "@obsidion/front-core/headless"
import {
  isGateCancelled,
  openCeremonyGate,
  type GateScreen,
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

const screen = (onLaptop: boolean, reach = "reachable"): GateScreen => ({
  auth: {
    probePhoneReach: async () => reach,
    probeLaptopCreation: async () => ({ local: true }),
  },
  refusals: () => 0,
  onLaptop: () => onLaptop,
  holdsSignIn: true,
})

const settled = () => new Promise((resolve) => setTimeout(resolve, 0))

describe("the ceremony gate", () => {
  it("hands a phone's sign-in its attempt at once", async () => {
    const machine = openCeremonyGate(passkey)
    const result = await machine.gate(undefined, screen(false))
    expect(result.signal.aborted).toBe(false)
    expect(machine.state.get()).toEqual({ kind: "idle" })
  })

  it("holds a laptop's sign-in on its sheet until the tap", async () => {
    const machine = openCeremonyGate(passkey)
    const call = machine.gate(undefined, screen(true))
    await settled()
    const held = machine.state.get()
    expect(held).toMatchObject({ kind: "awaiting-action", prompt: "sign-in" })
    if (held.kind === "awaiting-action") held.proceed()
    const result = await call
    expect(result.route).toBeUndefined()
    expect(machine.state.get()).toEqual({ kind: "idle" })
  })

  it("asks the browser before a creation, and routes the option the user picked", async () => {
    const machine = openCeremonyGate(passkey)
    const call = machine.gate({ purpose: "create" }, screen(true))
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
    const machine = openCeremonyGate(passkey)
    await expect(machine.gate({ purpose: "create" }, screen(true, "unreachable"))).rejects.toBe(
      unreachable,
    )
    expect(machine.state.get()).toEqual({ kind: "idle" })
  })

  it("ends a held call as a cancel, and aborts its attempt, on the user's cancel", async () => {
    const machine = openCeremonyGate(passkey)
    const call = machine.gate(undefined, screen(true))
    await settled()
    machine.cancel()
    await expect(call).rejects.toSatisfy(isGateCancelled)
    expect(machine.state.get()).toEqual({ kind: "idle" })
  })

  it("drops a held sheet when its screen unmounts", async () => {
    const machine = openCeremonyGate(passkey)
    const call = machine.gate({ purpose: "create" }, screen(true))
    await settled()
    machine.unmount()
    await expect(call).rejects.toSatisfy(isGateCancelled)
    expect(machine.state.get()).toEqual({ kind: "idle" })
  })
})

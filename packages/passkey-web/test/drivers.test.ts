/** The creation and assertion sequences at the driver level, over the fake ceremony. */
import { GPM_AAGUID, YUBIKEY_5_USB_A_AAGUID } from "@obsidion/core/constants"
import { describe, expect, it } from "vitest"
import { bytesToHex } from "../src/ceremony/bytes.js"
import type { DevicePosture } from "../src/policy/devicePosture.js"
import {
  type ObservedCeremony,
  runPasskeyAssertion,
  runPasskeyCreation,
} from "../src/policy/drivers.js"
import { candidatesFrom } from "../src/policy/evidence.js"
import { hmac } from "@noble/hashes/hmac"
import { sha256 as nobleSha256 } from "@noble/hashes/sha256"
import {
  FakePasskeyCeremony,
  type FakeCeremonyOptions,
  contextualiseLocal,
  fakePrf,
} from "./support/fakePasskeyCeremony.js"

/** Outside the measured set, and unknown to the name table, so a refusal cannot name it. */
const UNMEASURED = "0f0f0f0f-0f0f-0f0f-0f0f-0f0f0f0f0f0f"
/** Also outside the set, but the table knows it, so a refusal says which manager answered. */
const BITWARDEN = "d548826e-79b4-db40-a3d8-11116f7e8349"

const CHALLENGE = new Uint8Array(32).fill(9)

function create(
  posture: DevicePosture,
  fake: FakeCeremonyOptions,
  extra: { observe?: (event: ObservedCeremony) => void | Promise<void> } = {},
) {
  const ceremony = new FakePasskeyCeremony(fake)
  const run = runPasskeyCreation(ceremony, {
    posture,
    rpId: "localhost",
    rpName: "zk.money",
    userName: "@alice",
    challengeForChained: () => CHALLENGE,
    ...extra,
  })
  return { ceremony, run }
}

const named = (name: string) => expect.objectContaining({ name })

describe("runPasskeyCreation", () => {
  it("laptop: a phone's answer with both slots binds first", async () => {
    const { ceremony, run } = create("laptop", { route: "cross-device" })
    const result = await run
    expect(result.slot).toBe("first")
    expect(result.chained).toBeUndefined()
    expect(bytesToHex(result.prfOutput)).toBe(
      bytesToHex(ceremony.prfFor(result.created.credentialId, "first")),
    )
    expect(ceremony.creates[0]).toMatchObject({ authenticatorAttachment: "cross-platform" })
    // No hint, so the browser's own sheet offers the phone and the security key alike.
    expect(ceremony.creates[0]!.hints).toBeUndefined()
    expect(ceremony.creates[0]!.prfSecondSalt).toHaveLength(32)
  })

  it("phone: its own answer with both slots binds second, with no hints", async () => {
    const { ceremony, run } = create("phone", { route: "local" })
    const result = await run
    expect(result.slot).toBe("second")
    expect(bytesToHex(result.prfOutput)).toBe(
      bytesToHex(ceremony.prfFor(result.created.credentialId, "second")),
    )
    expect(ceremony.creates[0]).toMatchObject({ authenticatorAttachment: "platform" })
    expect(ceremony.creates[0]!.hints).toBeUndefined()
  })

  it("phone: a provider answering first only is a single-salt refusal", async () => {
    const { run } = create("phone", { route: "local", secondSlot: false })
    await expect(run).rejects.toThrow(named("SingleSaltProviderError"))
  })

  it("laptop: a local answer is refused before any provider or gate", async () => {
    const { ceremony, run } = create("laptop", { route: "local", aaguid: UNMEASURED })
    await expect(run).rejects.toThrow(named("PhoneRequiredError"))
    expect(ceremony.assertRequests).toHaveLength(0)
  })

  it("phone: another device's answer at creation is refused", async () => {
    const { run } = create("phone", { route: "cross-device" })
    await expect(run).rejects.toThrow(named("LocalPasskeyRequiredError"))
  })

  it("phone: a chained assertion answered by another device is refused", async () => {
    const { ceremony, run } = create("phone", {
      route: "local",
      prfAtCreate: false,
      assertAttachment: "cross-platform",
    })
    await expect(run).rejects.toThrow(named("LocalPasskeyRequiredError"))
    expect(ceremony.assertRequests).toHaveLength(1)
  })

  it("waits for the observer on the chained phase before checking its route", async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    let entered!: () => void
    const observing = new Promise<void>((resolve) => (entered = resolve))
    const { run } = create(
      "laptop",
      { route: "cross-device", prfAtCreate: false, assertAttachment: "platform" },
      {
        observe: async (event) => {
          if (event.phase !== "chained") return
          entered()
          await gate
        },
      },
    )
    let settled = false
    run.then(
      () => (settled = true),
      () => (settled = true),
    )
    await observing
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(settled).toBe(false)
    release()
    await expect(run).rejects.toThrow(named("PhoneRequiredError"))
  })

  it("an observer that throws ends the ceremony with its own error before any check", async () => {
    const { ceremony, run } = create(
      "laptop",
      { route: "local", prfAtCreate: false },
      {
        observe: () => {
          throw new Error("observer down")
        },
      },
    )
    await expect(run).rejects.toThrow(/observer down/)
    expect(ceremony.assertRequests).toHaveLength(0)
  })

  it("incomplete creation chains an assertion for the same credential with the caller's challenge", async () => {
    const phases: string[] = []
    const { ceremony, run } = create(
      "laptop",
      { route: "cross-device", prfAtCreate: false, createAuthData: false },
      { observe: async (event) => void phases.push(event.phase) },
    )
    const result = await run
    expect(result.chained).toBeDefined()
    expect(ceremony.assertRequests).toHaveLength(1)
    expect(ceremony.assertRequests[0]).toMatchObject({
      credentialIds: [result.created.credentialId],
      challenge: CHALLENGE,
    })
    expect(ceremony.assertRequests[0]!.hints).toBeUndefined()
    expect(ceremony.assertRequests[0]!.prfSecondSalt).toHaveLength(32)
    expect(phases).toEqual(["created", "chained"])
    expect(bytesToHex(result.prfOutput)).toBe(
      bytesToHex(ceremony.prfFor(result.created.credentialId, "first")),
    )
  })

  it("a chained answer from the wrong route is refused", async () => {
    const { run } = create("laptop", {
      route: "cross-device",
      prfAtCreate: false,
      assertAttachment: "platform",
    })
    await expect(run).rejects.toThrow(named("PhoneRequiredError"))
  })

  it("an unmeasured manager is refused by name before the chained assertion", async () => {
    const { ceremony, run } = create("laptop", {
      route: "cross-device",
      aaguid: BITWARDEN,
      prfAtCreate: false,
    })
    await expect(run).rejects.toMatchObject({
      name: "UnsupportedProviderError",
      kind: "manager",
      providerName: "Bitwarden",
    })
    expect(ceremony.assertRequests).toHaveLength(0)
  })

  it("refuses an unmeasured manager it cannot name, without inventing one", async () => {
    const { run } = create("laptop", { route: "cross-device", aaguid: UNMEASURED })
    await expect(run).rejects.toMatchObject({
      name: "UnsupportedProviderError",
      providerName: undefined,
    })
  })

  it("offers a security key as the alternative only where the sheet can show one", async () => {
    const failed = (posture: DevicePosture, fake: FakeCeremonyOptions) =>
      create(posture, fake).run.then(
        () => {
          throw new Error("expected a refusal")
        },
        (err: Error) => err,
      )
    const onLaptop = await failed("laptop", { route: "cross-device", aaguid: BITWARDEN })
    expect(onLaptop.message).toMatch(/security key/)
    // A phone's sheet only ever offers its own passkey, so naming a key there is a dead end.
    const onPhone = await failed("phone", { route: "local", aaguid: BITWARDEN })
    expect(onPhone.name).toBe("UnsupportedProviderError")
    expect(onPhone.message).not.toMatch(/security key/)
  })

  it("admits a measured manager, an absent id, and one the caller lists", async () => {
    const measured = await create("laptop", { route: "cross-device", aaguid: GPM_AAGUID }).run
    expect(measured.created.aaguid).toBe(GPM_AAGUID)
    const absent = await create("laptop", { route: "cross-device" }).run
    expect(absent.created.aaguid).toBeUndefined()
    const listed = await runPasskeyCreation(
      new FakePasskeyCeremony({ route: "cross-device", aaguid: UNMEASURED }),
      {
        posture: "laptop",
        rpId: "localhost",
        rpName: "zk.money",
        userName: "@alice",
        extraProviders: [UNMEASURED],
        challengeForChained: () => CHALLENGE,
      },
    )
    expect(listed.created.aaguid).toBe(UNMEASURED)
  })

  it("a passkey that cannot be backed up, or whose flags stay unreadable, is refused after the chain", async () => {
    const bound = create("laptop", { route: "cross-device", backupEligible: false })
    await expect(bound.run).rejects.toThrow(named("DeviceBoundPasskeyError"))
    const unknown = create("laptop", { route: "cross-device", backupEligible: "unknown" })
    await expect(unknown.run).rejects.toThrow(named("DeviceBoundPasskeyError"))
    expect(unknown.ceremony.assertRequests).toHaveLength(1)
  })

  it("no PRF at creation nor on the chained assertion is refused", async () => {
    const { run } = create("laptop", {
      route: "cross-device",
      prfAtCreate: false,
      prfAtAssert: false,
    })
    await expect(run).rejects.toThrow(named("NoPrfError"))
  })

  it("the observer sees the raw result, and is awaited, before a refusal is thrown", async () => {
    const seen: ObservedCeremony[] = []
    let settled = false
    const { run } = create(
      "laptop",
      { route: "local", aaguid: UNMEASURED },
      {
        observe: async (event) => {
          seen.push(event)
          await new Promise((resolve) => setTimeout(resolve, 5))
          settled = true
        },
      },
    )
    await expect(run).rejects.toThrow(named("PhoneRequiredError"))
    expect(settled).toBe(true)
    expect(seen).toHaveLength(1)
    expect(seen[0]!.phase).toBe("created")
    expect((seen[0]!.result as { aaguid?: string }).aaguid).toBe(UNMEASURED)
  })

  it("sends no hints on a laptop, with or without the consumer's null", async () => {
    const { ceremony, run } = create("laptop", { route: "cross-device" }, {})
    await run
    expect(ceremony.creates[0]!.hints).toBeUndefined()
    const quiet = new FakePasskeyCeremony({ route: "cross-device" })
    await runPasskeyCreation(quiet, {
      posture: "laptop",
      rpId: "localhost",
      rpName: "zk.money",
      userName: "@alice",
      laptopHints: null,
      challengeForChained: () => CHALLENGE,
    })
    expect(quiet.creates[0]!.hints).toBeUndefined()
  })
})

describe("the fake's security key", () => {
  it("applies the browser's contextualisation once on either route, and nothing of its own", () => {
    // Asserted against the primitives, not against the fake's own table: every other key test
    // compares the driver's output to `prfFor`, which reads that table, so a wrong model would
    // agree with itself. This is the only statement of how a hardware key derives.
    const secret = new Uint8Array(32).fill(3)
    const salt = new Uint8Array(32).fill(4)
    const once = hmac(nobleSha256, secret, contextualiseLocal(salt))
    for (const route of ["local", "cross-device"] as const) {
      expect(fakePrf(secret, salt, "security-key", route)).toEqual(once)
    }
  })
})

describe("security keys at creation", () => {
  /** A roaming key: another device's answer over physical transports, and no backup by design. */
  const key = (over: FakeCeremonyOptions = {}) => ({
    route: "cross-device" as const,
    manager: "security-key" as const,
    transports: ["usb"],
    backupEligible: false as const,
    ...over,
  })

  it("skips the backup gate, chains for the PRF a key withholds, and binds first", async () => {
    const { ceremony, run } = create("laptop", key({ prfAtCreate: false }))
    const result = await run
    expect(result.securityKey).toBe(true)
    expect(result.slot).toBe("first")
    expect(ceremony.assertRequests).toHaveLength(1)
    expect(bytesToHex(result.prfOutput)).toBe(
      bytesToHex(ceremony.prfFor(result.created.credentialId, "first")),
    )
  })

  it("needs no chained assertion when the key answers at creation", async () => {
    const { ceremony, run } = create("laptop", key({ transports: ["nfc", "usb"] }))
    const result = await run
    expect(result.securityKey).toBe(true)
    expect(result.slot).toBe("first")
    expect(ceremony.assertRequests).toHaveLength(0)
  })

  it("a phone over QR is not a key, so its backup flag still decides", async () => {
    const viaPhone = { route: "cross-device" as const, transports: ["hybrid", "internal"] }
    const ok = await create("laptop", { ...viaPhone, backupEligible: true }).run
    expect(ok.securityKey).toBe(false)
    expect(ok.slot).toBe("first")
    for (const transports of [["hybrid", "internal"], ["usb", "something-new"], undefined]) {
      const { run } = create("laptop", {
        route: "cross-device",
        transports,
        backupEligible: false,
      })
      await expect(run).rejects.toThrow(named("DeviceBoundPasskeyError"))
    }
  })

  it("refuses a key whose flags never became readable", async () => {
    const { run } = create("laptop", key({ backupEligible: "unknown", createAuthData: false }))
    await expect(run).rejects.toThrow(named("DeviceBoundPasskeyError"))
  })

  it("refuses a key that returned no PRF on either ceremony", async () => {
    const { run } = create("laptop", key({ prfAtCreate: false, prfAtAssert: false }))
    await expect(run).rejects.toThrow(named("NoPrfError"))
  })

  it("is refused on a phone by the route rule, before its class is even asked", async () => {
    const { ceremony, run } = create("phone", key())
    await expect(run).rejects.toThrow(named("LocalPasskeyRequiredError"))
    expect(ceremony.assertRequests).toHaveLength(0)
  })

  it("admits a key whose own id surfaced", async () => {
    const result = await create("laptop", key({ aaguid: YUBIKEY_5_USB_A_AAGUID })).run
    expect(result.securityKey).toBe(true)
    expect(result.slot).toBe("first")
  })

  it("refuses a key reporting a manager's id, with the key's own advice", async () => {
    const { run } = create("laptop", key({ aaguid: GPM_AAGUID }))
    await expect(run).rejects.toMatchObject({
      name: "UnsupportedProviderError",
      kind: "security-key",
    })
    await expect(run).rejects.toThrow(/FIDO2/)
  })

  it("gives a key whose transports were withheld the key's advice, not a manager's", async () => {
    // Classed as a phone, so the backup gate applied; the orphan is still on the key.
    const { run } = create("laptop", {
      route: "cross-device",
      aaguid: YUBIKEY_5_USB_A_AAGUID,
      backupEligible: true,
    })
    await expect(run).rejects.toMatchObject({
      name: "UnsupportedProviderError",
      kind: "security-key",
    })
    await expect(run).rejects.toThrow(/FIDO2/)
  })
})

describe("runPasskeyAssertion", () => {
  async function assertion(posture: DevicePosture, fake: FakeCeremonyOptions) {
    const ceremony = new FakePasskeyCeremony(fake)
    const created = await ceremony.create({
      rpId: "localhost",
      rpName: "zk.money",
      userName: "@alice",
      prfFirstSalt: new Uint8Array(32),
    })
    const phases: string[] = []
    const result = runPasskeyAssertion(ceremony, {
      posture,
      rpId: "localhost",
      challenge: CHALLENGE,
      credentialIds: [created.credentialId],
      observe: (event) => void phases.push(event.phase),
    })
    return { ceremony, created, result, phases }
  }

  it("phone: another device's answer is returned and yields both candidates", async () => {
    const { ceremony, created, result, phases } = await assertion("phone", {
      route: "cross-device",
    })
    const raw = await result
    expect(phases).toEqual(["asserted"])
    const candidates = candidatesFrom(raw)
    expect(bytesToHex(candidates.first!)).toBe(
      bytesToHex(ceremony.prfFor(created.credentialId, "first")),
    )
    expect(bytesToHex(candidates.second!)).toBe(
      bytesToHex(ceremony.prfFor(created.credentialId, "second")),
    )
    expect(ceremony.assertRequests[0]).toMatchObject({
      credentialIds: [created.credentialId],
      challenge: CHALLENGE,
    })
    expect(ceremony.assertRequests[0]!.hints).toBeUndefined()
    expect(ceremony.assertRequests[0]!.prfSecondSalt).toHaveLength(32)
  })

  it("the caller's signal reaches the ceremony", async () => {
    const ceremony = new FakePasskeyCeremony({ route: "cross-device" })
    const created = await ceremony.create({
      rpId: "localhost",
      rpName: "zk.money",
      userName: "@alice",
      prfFirstSalt: new Uint8Array(32),
    })
    const controller = new AbortController()
    await runPasskeyAssertion(ceremony, {
      posture: "phone",
      rpId: "localhost",
      challenge: CHALLENGE,
      credentialIds: [created.credentialId],
      signal: controller.signal,
    })
    expect(ceremony.assertRequests[0]!.signal).toBe(controller.signal)
  })

  it("laptop: the record's transports reach the ceremony, minus the device's own", async () => {
    const ceremony = new FakePasskeyCeremony({ route: "cross-device" })
    const created = await ceremony.create({
      rpId: "localhost",
      rpName: "zk.money",
      userName: "@alice",
      prfFirstSalt: new Uint8Array(32),
    })
    await runPasskeyAssertion(ceremony, {
      posture: "laptop",
      rpId: "localhost",
      challenge: CHALLENGE,
      credentialIds: [created.credentialId],
      transports: ["hybrid", "internal"],
    })
    expect(ceremony.assertRequests[0]!.transports).toEqual(["hybrid"])
  })

  it("laptop: a credential with no recorded transports names the cross-device routes", async () => {
    const { ceremony, result } = await assertion("laptop", { route: "cross-device" })
    await result
    expect(ceremony.assertRequests[0]!.transports).toEqual([
      "hybrid",
      "usb",
      "nfc",
      "ble",
      "smart-card",
    ])
  })

  it("laptop: a local answer is refused, after the observer saw it", async () => {
    const { result, phases } = await assertion("laptop", { route: "local" })
    await expect(result).rejects.toThrow(named("PhoneRequiredError"))
    expect(phases).toEqual(["asserted"])
  })

  it("waits for the observer before checking the route", async () => {
    const ceremony = new FakePasskeyCeremony({ route: "local" })
    await ceremony.create({
      rpId: "localhost",
      rpName: "zk.money",
      userName: "@alice",
      prfFirstSalt: new Uint8Array(32),
    })
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    let entered!: () => void
    const observing = new Promise<void>((resolve) => (entered = resolve))
    const result = runPasskeyAssertion(ceremony, {
      posture: "laptop",
      rpId: "localhost",
      challenge: CHALLENGE,
      observe: () => {
        entered()
        return gate
      },
    })
    let settled = false
    result.then(
      () => (settled = true),
      () => (settled = true),
    )
    await observing
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(settled).toBe(false)
    release()
    await expect(result).rejects.toThrow(named("PhoneRequiredError"))
  })

  it("an observer that throws ends the assertion with its own error", async () => {
    const ceremony = new FakePasskeyCeremony({ route: "local" })
    await ceremony.create({
      rpId: "localhost",
      rpName: "zk.money",
      userName: "@alice",
      prfFirstSalt: new Uint8Array(32),
    })
    await expect(
      runPasskeyAssertion(ceremony, {
        posture: "laptop",
        rpId: "localhost",
        challenge: CHALLENGE,
        observe: () => Promise.reject(new Error("observer down")),
      }),
    ).rejects.toThrow(/observer down/)
  })

  it("laptop: a phone's answer is returned raw for the caller's own gates", async () => {
    const { ceremony, result } = await assertion("laptop", {
      route: "cross-device",
      backupEligible: false,
    })
    const raw = await result
    expect(raw.backupEligible).toBe(false)
    expect(ceremony.assertRequests[0]!.hints).toBeUndefined()
    // Another device answered: a security key, or a phone passkey no anchor will match.
    expect(candidatesFrom(raw).first).toBeDefined()
  })

  it("phone: its own answer that cannot be backed up is still refused", async () => {
    const { result } = await assertion("phone", { route: "local", backupEligible: false })
    const raw = await result
    expect(() => candidatesFrom(raw)).toThrow(named("DeviceBoundPasskeyError"))
  })
})

// @vitest-environment node
import type { PasskeyCeremony } from "../../../src/platform/auth/passkey/ceremony/passkeyCeremony"
import { beforeEach, describe, expect, it, type Mock, vi } from "vitest"
import {
  type SigningSteering,
  SignerKeyMismatchError,
  makeWebauthnSignFn,
  signatureMatchesKey,
} from "../../../src/platform/auth/webauthnSigning"
import { createWalletPasskeys, type WalletPasskeys } from "../../../src/lib/passkeyTelemetry"
import { FakePasskeyCeremony } from "../../support/fakePasskeyCeremony"
import { passkeyEvents } from "../../support/passkeyTelemetryHarness"

/** Passkeys whose reports nobody reads. */
const unheard = createWalletPasskeys(() => {})

const createRequest = {
  rpId: "localhost",
  rpName: "test",
  userName: "@alice",
  prfFirstSalt: new Uint8Array(32),
}

/** A signing report that records what it heard, in order. */
function signingEvents() {
  const seen: string[] = []
  return {
    seen,
    report: {
      start: () => void seen.push("start"),
      end: (failed?: boolean) => void seen.push(failed ? "end:failed" : "end"),
    },
  }
}

describe("makeWebauthnSignFn", () => {
  it("a signature by the signer's key is returned, and signing ends as done", async () => {
    const ceremony = new FakePasskeyCeremony()
    const created = await ceremony.create(createRequest)
    const events = signingEvents()
    const sign = makeWebauthnSignFn(
      unheard,
      ceremony,
      "localhost",
      created.credentialId,
      created.pubkey,
      undefined,
      events.report,
    )
    const result = await sign(Buffer.alloc(32, 7))
    expect(await signatureMatchesKey(result, created.pubkey)).toBe(true)
    expect(result.signature).toHaveLength(64)
    expect(events.seen).toEqual(["start", "end"])
  })
})

describe("makeWebauthnSignFn passkey telemetry", () => {
  /** This test's page load: its passkeys, whose reports reach `fireEvent`. */
  const fireEvent = vi.fn()
  let passkeys: WalletPasskeys

  beforeEach(() => {
    fireEvent.mockClear()
    passkeys = createWalletPasskeys((props) => fireEvent("passkey_ceremony", props))
  })

  /** A fake the tracker hears, behind the tracker's wrapper. */
  const tracked = () => {
    const inner = new FakePasskeyCeremony({ onRequest: passkeys.tracker.requestHook })
    return { inner, ceremony: passkeys.tracker.wrap(inner) }
  }

  it("names the flow that asked, even when another takes the screen while the steering loads", async () => {
    const { inner, ceremony } = tracked()
    const created = await inner.create(createRequest)
    let loadSteering!: () => void
    const steering: SigningSteering = {
      transports: () => new Promise((resolve) => (loadSteering = () => resolve(undefined))),
      learned: () => {},
      refused: () => {},
    }
    const sign = makeWebauthnSignFn(
      passkeys,
      ceremony,
      "localhost",
      created.credentialId,
      created.pubkey,
      steering,
    )
    const releaseSend = passkeys.holdSigningFlow("send")
    const signing = sign(Buffer.alloc(32, 7))
    const releaseWithdraw = passkeys.holdSigningFlow("withdraw")
    loadSteering()
    await signing
    releaseWithdraw()
    releaseSend()
    expect(passkeyEvents(fireEvent)).toEqual([
      expect.objectContaining({ ceremony: "approve_tx", flow: "send", outcome: "succeeded" }),
    ])
  })

  it("reports a signature by another key as a signer mismatch, and still throws it", async () => {
    const { inner, ceremony } = tracked()
    const created = await inner.create(createRequest)
    const other = await inner.create({ ...createRequest, userName: "@bob" })
    const events = signingEvents()
    const sign = makeWebauthnSignFn(
      passkeys,
      ceremony,
      "localhost",
      created.credentialId,
      other.pubkey,
      undefined,
      events.report,
    )
    await expect(sign(Buffer.alloc(32, 7))).rejects.toBeInstanceOf(SignerKeyMismatchError)
    expect(events.seen).toEqual(["start", "end:failed"])
    expect(passkeyEvents(fireEvent)).toEqual([
      expect.objectContaining({
        outcome: "failed",
        reason: "signer_mismatch",
        prompts: "1",
        attempt: "1",
      }),
    ])
  })
})

describe("makeWebauthnSignFn steering", () => {
  const steering = (
    steer: { transports: readonly string[]; inferred: boolean } | undefined,
  ): SigningSteering & {
    learned: Mock<NonNullable<SigningSteering["learned"]>>
    refused: Mock<NonNullable<SigningSteering["refused"]>>
  } => ({
    transports: async () => steer,
    learned: vi.fn<NonNullable<SigningSteering["learned"]>>(),
    refused: vi.fn<NonNullable<SigningSteering["refused"]>>(),
  })

  it("hands the caller's signal to the ceremony, so a cancel ends it before its prompt opens", async () => {
    const ceremony = new FakePasskeyCeremony()
    const created = await ceremony.create(createRequest)
    const sign = makeWebauthnSignFn(
      unheard,
      ceremony,
      "localhost",
      created.credentialId,
      created.pubkey,
    )
    const cancel = new AbortController()
    await sign(Buffer.alloc(32, 7), { signal: cancel.signal })
    expect(ceremony.assertRequests.at(-1)!.signal).toBe(cancel.signal)
  })

  it("any failure of an inferred attempt is a refusal, an abort included", async () => {
    const inner = new FakePasskeyCeremony()
    const created = await inner.create(createRequest)
    for (const [name, refusals] of [
      ["AbortError", 1],
      ["NotSupportedError", 1],
      ["TypeError", 1],
      ["Error", 1],
    ] as const) {
      const ceremony: PasskeyCeremony = {
        create: (request) => inner.create(request),
        assert: async () => {
          throw Object.assign(new Error("ended"), { name })
        },
      }
      const steer = steering({ transports: ["usb"], inferred: true })
      const sign = makeWebauthnSignFn(
        unheard,
        ceremony,
        "localhost",
        created.credentialId,
        created.pubkey,
        steer,
      )
      await expect(sign(Buffer.alloc(32, 7))).rejects.toMatchObject({ name })
      expect(steer.refused).toHaveBeenCalledTimes(refusals)
    }
  })
})

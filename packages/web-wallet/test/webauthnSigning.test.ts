// @vitest-environment node
import { provingProgress } from "@obsidion/proving-progress"
import { cancelOperation, startOperation } from "@obsidion/sdk"
import type { PasskeyAssertRequest, PasskeyCeremony } from "@obsidion/passkey-web"
import { describe, expect, it, vi } from "vitest"
import {
  SignerKeyMismatchError,
  type SigningSteering,
  makeWebauthnSignFn,
  signatureMatchesKey,
} from "../src/platform/auth/webauthnSigning"
import { FakePasskeyCeremony } from "./support/fakePasskeyCeremony"

/** A ceremony that waits in a queue before it issues the credential request. */
function queuedCeremony(inner: FakePasskeyCeremony) {
  let release!: () => void
  const queued = new Promise<void>((resolve) => (release = resolve))
  const requests: PasskeyAssertRequest[] = []
  const issued: PasskeyAssertRequest[] = []
  const ceremony: PasskeyCeremony = {
    create: (request) => inner.create(request),
    assert: async (request) => {
      requests.push(request)
      await queued
      request.signal?.throwIfAborted()
      issued.push(request)
      return inner.assert(request)
    },
  }
  return { ceremony, release, requests, issued }
}

const createRequest = {
  rpId: "localhost",
  rpName: "test",
  userName: "@alice",
  prfFirstSalt: new Uint8Array(32),
}

/** The signing events in order, until `stop`. */
function signingEvents() {
  const seen: string[] = []
  const onStart = () => void seen.push("start")
  const onEnd = (event: { failed?: boolean }) => void seen.push(event.failed ? "end:failed" : "end")
  provingProgress.on("signing-start", onStart)
  provingProgress.on("signing-end", onEnd)
  return {
    seen,
    stop: () => {
      provingProgress.off("signing-start", onStart)
      provingProgress.off("signing-end", onEnd)
    },
  }
}

describe("makeWebauthnSignFn", () => {
  it("a signature by the signer's key is returned, and signing ends as done", async () => {
    const ceremony = new FakePasskeyCeremony()
    const created = await ceremony.create(createRequest)
    const sign = makeWebauthnSignFn(ceremony, "localhost", created.credentialId, created.pubkey)
    const events = signingEvents()
    const result = await sign(Buffer.alloc(32, 7))
    events.stop()
    expect(await signatureMatchesKey(result, created.pubkey)).toBe(true)
    expect(result.signature).toHaveLength(64)
    expect(events.seen).toEqual(["start", "end"])
  })

  it("a signature by another key is refused, and signing ends as failed", async () => {
    const ceremony = new FakePasskeyCeremony()
    const created = await ceremony.create(createRequest)
    const other = await ceremony.create({ ...createRequest, userName: "@bob" })
    const sign = makeWebauthnSignFn(ceremony, "localhost", created.credentialId, other.pubkey)
    const events = signingEvents()
    await expect(sign(Buffer.alloc(32, 7))).rejects.toBeInstanceOf(SignerKeyMismatchError)
    events.stop()
    expect(events.seen).toEqual(["start", "end:failed"])
  })

  it("signing inside a live operation hands its abort signal to the ceremony", async () => {
    const fake = new FakePasskeyCeremony()
    const created = await fake.create(createRequest)
    const queue = queuedCeremony(fake)
    const sign = makeWebauthnSignFn(
      queue.ceremony,
      "localhost",
      created.credentialId,
      created.pubkey,
    )
    const operation = startOperation("send")
    try {
      const signing = sign(Buffer.alloc(32, 7))
      queue.release()
      await signing
      expect(queue.requests[0]?.signal).toBe(operation.context.abortController.signal)
    } finally {
      operation.end()
    }
  })

  it("a cancel while the ceremony is still queued ends signing as failed and issues no request", async () => {
    const fake = new FakePasskeyCeremony()
    const created = await fake.create(createRequest)
    const queue = queuedCeremony(fake)
    const sign = makeWebauthnSignFn(
      queue.ceremony,
      "localhost",
      created.credentialId,
      created.pubkey,
    )
    const operation = startOperation("send")
    const events = signingEvents()
    try {
      const signing = sign(Buffer.alloc(32, 7))
      expect(cancelOperation(operation.operationId)).toBe("aborted")
      queue.release()
      const err = await signing.catch((e: unknown) => e)
      expect((err as Error).name).toBe("AbortError")
      expect(queue.issued).toEqual([])
      expect(events.seen).toEqual(["start", "end:failed"])
    } finally {
      events.stop()
      operation.end()
    }
  })

  it("signing with no live operation passes no signal", async () => {
    const fake = new FakePasskeyCeremony()
    const created = await fake.create(createRequest)
    const queue = queuedCeremony(fake)
    const sign = makeWebauthnSignFn(
      queue.ceremony,
      "localhost",
      created.credentialId,
      created.pubkey,
    )
    const signing = sign(Buffer.alloc(32, 7))
    queue.release()
    await signing
    expect(queue.requests[0]?.signal).toBeUndefined()
  })
})

describe("makeWebauthnSignFn steering", () => {
  const steering = (
    steer: { transports: readonly string[]; inferred: boolean } | undefined,
  ): SigningSteering & {
    learned: ReturnType<typeof vi.fn>
    refused: ReturnType<typeof vi.fn>
  } => ({
    transports: async () => steer,
    learned: vi.fn(),
    refused: vi.fn(),
  })

  it("sends the transports it is given and reports the assertion that answered", async () => {
    const ceremony = new FakePasskeyCeremony()
    const created = await ceremony.create(createRequest)
    const steer = steering({ transports: ["usb"], inferred: false })
    const sign = makeWebauthnSignFn(
      ceremony,
      "localhost",
      created.credentialId,
      created.pubkey,
      steer,
    )
    await sign(Buffer.alloc(32, 7))
    expect(ceremony.assertRequests.at(-1)!.transports).toEqual(["usb"])
    expect(steer.learned).toHaveBeenCalledWith(
      expect.objectContaining({ credentialId: created.credentialId }),
    )
  })

  it("sends no transports when it is given none", async () => {
    const ceremony = new FakePasskeyCeremony()
    const created = await ceremony.create(createRequest)
    const sign = makeWebauthnSignFn(
      ceremony,
      "localhost",
      created.credentialId,
      created.pubkey,
      steering(undefined),
    )
    await sign(Buffer.alloc(32, 7))
    expect(ceremony.assertRequests.at(-1)!).not.toHaveProperty("transports")
  })

  it("a refused inference is reported; a refused creation list is not", async () => {
    const inner = new FakePasskeyCeremony()
    const created = await inner.create(createRequest)
    const ceremony: PasskeyCeremony = {
      create: (request) => inner.create(request),
      assert: async () => {
        throw Object.assign(new Error("no authenticator"), { name: "NotAllowedError" })
      },
    }
    for (const inferred of [true, false]) {
      const steer = steering({ transports: ["usb"], inferred })
      const sign = makeWebauthnSignFn(
        ceremony,
        "localhost",
        created.credentialId,
        created.pubkey,
        steer,
      )
      await expect(sign(Buffer.alloc(32, 7))).rejects.toMatchObject({ name: "NotAllowedError" })
      expect(steer.refused).toHaveBeenCalledTimes(inferred ? 1 : 0)
      expect(steer.learned).not.toHaveBeenCalled()
    }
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

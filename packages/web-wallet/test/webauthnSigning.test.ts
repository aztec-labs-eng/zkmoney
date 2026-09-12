// @vitest-environment node
import { provingProgress } from "@obsidion/proving-progress"
import { describe, expect, it } from "vitest"
import {
  SignerKeyMismatchError,
  makeWebauthnSignFn,
  signatureMatchesKey,
} from "../src/platform/auth/webauthnSigning"
import { FakePasskeyCeremony } from "./support/fakePasskeyCeremony"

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
})

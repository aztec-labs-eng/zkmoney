import { SOURCE_GENERATION_PROTOCOL } from "@obsidion/core/types"
import { describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({
  getSecretKey: vi.fn(async () => "0x01"),
}))

vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/sdk")>()),
  WebAuthnAlphaAuthProvider: class {},
}))

const { WebAuthnAlphaAuthProvider } = await import("@obsidion/sdk")
const { checkedModule, loadSourceGeneration, sourceAccountKeys, withSourceSigner } = await import(
  "../../src/platform/sourceGeneration"
)

describe("loadSourceGeneration", () => {
  it("refuses a version this build ships no bundle for", async () => {
    await expect(loadSourceGeneration("4")).rejects.toThrow(/cannot read an Aztec 4 network/)
  })
})

describe("checkedModule", () => {
  const bundle = (protocol: number, aztecVersion: string) => ({ protocol, aztecVersion } as never)

  it("takes a bundle of this protocol and major version", () => {
    const module = bundle(SOURCE_GENERATION_PROTOCOL, "5.2.0")
    expect(checkedModule("5", module)).toBe(module)
  })

  it("refuses a protocol 5 bundle, which builds the executor call itself", () => {
    expect(() => checkedModule("5", bundle(5, "5.2.0"))).toThrow(
      `The Aztec 5 bundle speaks protocol 5, not ${SOURCE_GENERATION_PROTOCOL}`,
    )
  })

  it("refuses a bundle of another major version", () => {
    expect(() => checkedModule("5", bundle(SOURCE_GENERATION_PROTOCOL, "6.0.0"))).toThrow(
      /built for Aztec 6.0.0/,
    )
  })
})

describe("withSourceSigner", () => {
  it("gives each overlapping build its own signer, one build at a time", async () => {
    const auth = Object.assign(Object.create(WebAuthnAlphaAuthProvider.prototype), {
      getPubkeys: async () => [Buffer.from("01", "hex"), Buffer.from("02", "hex")],
      signChallenge: async (challenge: Buffer) => `raw ${challenge.toString("hex")}`,
    })
    const keys = await sourceAccountKeys(
      { getAuthProvider: () => auth } as never,
      {
        getSecretKey: h.getSecretKey,
      } as never,
    )
    const through = (run: string) =>
      ((sign: (c: Uint8Array) => Promise<unknown>) => async (c: Uint8Array) =>
        `${run}: ${await sign(c)}`) as never
    let release!: () => void
    const held = new Promise<void>((resolve) => (release = resolve))

    const a = withSourceSigner(through("a"), async () => {
      await held
      return keys.passkey.sign(new Uint8Array([0xaa]))
    })
    const b = withSourceSigner(through("b"), () => keys.passkey.sign(new Uint8Array([0xbb])))
    release()

    expect(await a).toBe("a: raw aa")
    expect(await b).toBe("b: raw bb")
    expect(await keys.passkey.sign(new Uint8Array([0xcc]))).toBe("raw cc")
  })
})

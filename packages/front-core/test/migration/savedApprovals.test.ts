import { describe, expect, it, vi } from "vitest"
import { ApprovalNeededError, ApprovalSavedError } from "@obsidion/sdk"
import {
  ApprovalGate,
  approvalsPrefix,
  savedChallengeSigner,
  webAuthnAssertionCodec,
} from "../../src/core/migration/savedApprovals"

function memory() {
  const items = new Map<string, string>()
  return {
    items,
    getItem: vi.fn(async (key: string) => items.get(key) ?? null),
    setItem: vi.fn(async (key: string, value: string) => {
      items.set(key, value)
    }),
  }
}

const assertion = () => ({
  signature: new Uint8Array([1, 2, 3]),
  authenticatorData: new Uint8Array([4, 5]),
  clientDataJSON: new TextEncoder().encode('{"type":"webauthn.get"}'),
})

describe("saved approvals", () => {
  it("asks once per challenge and returns the saved assertion after", async () => {
    const storage = memory()
    const sign = vi.fn(async () => assertion())
    const saved = savedChallengeSigner(sign, storage, "upgrade/approvals", webAuthnAssertionCodec)
    const challenge = Buffer.from("aa".repeat(32), "hex")

    const first = await saved(challenge)
    const again = await savedChallengeSigner(
      sign,
      storage,
      "upgrade/approvals",
      webAuthnAssertionCodec,
    )(challenge)

    const bytes = (value: typeof first) => Object.values(value).map((field) => [...field])
    expect(sign).toHaveBeenCalledOnce()
    expect(bytes(again)).toEqual(bytes(first))
  })

  it("asks again for another challenge or another run's approvals", async () => {
    const storage = memory()
    const sign = vi.fn(async (_challenge: `0x${string}`) => ({ signature: "0x01" }))
    await savedChallengeSigner(sign, storage, "run-a")("0xaa")
    await savedChallengeSigner(sign, storage, "run-a")("0xbb")
    await savedChallengeSigner(sign, storage, "run-b")("0xaa")
    expect(sign).toHaveBeenCalledTimes(3)
  })

  it("keeps one run's approvals apart by the passkey that signs them", async () => {
    const storage = memory()
    const sign = vi.fn(async (_challenge: `0x${string}`) => ({ signature: "0x01" }))
    const alice = { qx: "0xAB", qy: "0xCD" }
    const bob = { qx: "0xab", qy: "0xef" }
    expect(approvalsPrefix("run", alice)).toBe(approvalsPrefix("run", { qx: "0xab", qy: "0xcd" }))
    expect(approvalsPrefix("run")).toBe("run/approvals")
    await savedChallengeSigner(sign, storage, approvalsPrefix("run", alice))("0xaa")
    await savedChallengeSigner(sign, storage, approvalsPrefix("run", bob))("0xaa")
    await savedChallengeSigner(sign, storage, approvalsPrefix("run", alice))("0xaa")
    expect(sign).toHaveBeenCalledTimes(2)
  })

  it("stops an approval pass's build once the approval is saved, new or not", async () => {
    const storage = memory()
    const gate = new ApprovalGate()
    const sign = vi.fn(async (_challenge: `0x${string}`) => ({ signature: "0x01" }))
    const saved = savedChallengeSigner(sign, storage, "run", undefined, gate)

    await expect(gate.approvalPass(() => saved("0xaa"))).rejects.toThrow(ApprovalSavedError)
    await expect(gate.approvalPass(() => saved("0xaa"))).rejects.toThrow(ApprovalSavedError)
    expect(await saved("0xaa")).toEqual({ signature: "0x01" })
    expect(sign).toHaveBeenCalledOnce()
  })

  it("asks no one once its run is cancelled, but still returns a saved approval", async () => {
    const storage = memory()
    const gate = new ApprovalGate()
    const sign = vi.fn(async (_challenge: `0x${string}`) => ({ signature: "0x01" }))
    const saved = savedChallengeSigner(sign, storage, "run", undefined, gate)
    await saved("0xaa")
    const cancel = new AbortController()
    gate.signal = cancel.signal
    cancel.abort()

    await expect(saved("0xbb")).rejects.toThrow()
    expect(await saved("0xaa")).toEqual({ signature: "0x01" })
    expect(sign).toHaveBeenCalledOnce()
  })

  it("closes an open prompt when its run is cancelled, and saves nothing", async () => {
    const storage = memory()
    const gate = new ApprovalGate()
    const cancel = new AbortController()
    gate.signal = cancel.signal
    const sign = (_challenge: `0x${string}`, opts?: { signal?: AbortSignal }) =>
      new Promise<object>((_, reject) =>
        opts?.signal?.addEventListener("abort", () => reject(opts.signal!.reason)),
      )
    const pending = savedChallengeSigner(sign, storage, "run", undefined, gate)("0xaa")
    cancel.abort()

    await expect(pending).rejects.toMatchObject({ name: "AbortError" })
    expect(storage.items.size).toBe(0)
  })

  it("asks no one outside the user's own action, but still returns a saved approval", async () => {
    const storage = memory()
    const gate = new ApprovalGate()
    const sign = vi.fn(async (_challenge: `0x${string}`) => ({ signature: "0x01" }))
    const saved = savedChallengeSigner(sign, storage, "run", undefined, gate)
    await saved("0xaa")
    gate.prompts = false

    await expect(saved("0xbb")).rejects.toThrow(ApprovalNeededError)
    expect(await saved("0xaa")).toEqual({ signature: "0x01" })
    expect(sign).toHaveBeenCalledOnce()
  })

  it("saves nothing when the prompt is refused", async () => {
    const storage = memory()
    const sign = vi.fn(async () => {
      throw new Error("The operation either timed out or was not allowed")
    })
    // eslint-disable-next-line no-restricted-syntax -- ZKM-1625
    await expect(savedChallengeSigner(sign, storage, "run")("0xaa")).rejects.toThrow("not allowed")
    expect(storage.items.size).toBe(0)
  })
})

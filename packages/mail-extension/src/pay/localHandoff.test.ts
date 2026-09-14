import { beforeEach, afterEach, describe, expect, it, vi } from "vitest"
import { keepLocalHandoff, localHandoffStatus, serveLocalHandoff, type LocalHandoff } from "./localHandoff"
import { WALLET_ORIGIN, writeWalletOrigin } from "./handoffLink"

const wallet = { url: `${WALLET_ORIGIN}/invoice-pay` }
const draft = () => ({
  link: {
    v: 2 as const,
    network: { name: "testnet", nodeUrl: "https://rpc.example" },
    invoice: { intentId: "intent", dkimKeyHash: "1" },
    expiresAt: Date.now() + 60_000,
    transferId: "tr",
    show: {
      payeeDomain: "supplier.example",
      destination: { iban: "GB123" },
      invoiced: { value: "1.00", currency: "GBP" },
      deposit: { amount: "2", currency: "usdc", chain: "ethereum", toAddress: "0xabc" },
    },
  },
  invoice: {
    now: 1,
    leafCount: 1,
    pageRootCount: 2,
    dkimKeyHash: "1",
    dkim: ["1"],
    candidates: ["2"],
    capsules: [{ slot: 65536, fields: ["3"] }],
  },
  payout: { publicInputs: ["4"], proofFields: ["5"], vk: { fields: ["6"], hash: "7" } },
})

let local: Record<string, unknown> = {}
beforeEach(() => {
  local = {}
  const values: Record<string, LocalHandoff> = {}
  vi.stubGlobal("chrome", {
    runtime: { id: "a".repeat(32) },
    storage: {
      session: {
        get: async (key: string | null) => (key === null ? { ...values } : { [key]: values[key] }),
        set: async (patch: Record<string, LocalHandoff>) => Object.assign(values, structuredClone(patch)),
        remove: async (keys: string[]) => keys.forEach((key) => delete values[key]),
      },
      local: {
        get: async (key: string) => ({ [key]: local[key] }),
        set: async (patch: Record<string, unknown>) => Object.assign(local, patch),
        remove: async (key: string) => { delete local[key] },
      },
    },
  })
})
afterEach(() => vi.unstubAllGlobals())

describe("browser-held invoice proofs", () => {
  it("hands the complete PDF witness directly to the configured wallet", async () => {
    const input = draft()
    const link = await keepLocalHandoff(input)
    const result = await serveLocalHandoff({ type: "INVOICE_HANDOFF_READ", ...link.proofs }, wallet)
    expect(result).toMatchObject({ invoice: input.invoice, payout: input.payout, sent: null })
    expect(link.proofs.origin).toBe(`chrome-extension://${"a".repeat(32)}`)
  })
  it("refuses a different web origin or a wrong capability", async () => {
    const link = await keepLocalHandoff(draft())
    const request = { type: "INVOICE_HANDOFF_READ", ...link.proofs }
    await expect(serveLocalHandoff(request, { url: "https://mail.google.com" })).rejects.toThrow(
      "Wallet origin refused",
    )
    await expect(serveLocalHandoff({ ...request, token: "wrong" }, wallet)).rejects.toThrow("Unknown payment")
  })
  it("reports once, accepts an identical retry, and refuses another transaction", async () => {
    const link = await keepLocalHandoff(draft())
    const request = { type: "INVOICE_HANDOFF_SENT", ...link.proofs, txHash: "0xabc", escrowAddress: "0x123" }
    await serveLocalHandoff(request, wallet)
    await serveLocalHandoff(request, wallet)
    expect(await localHandoffStatus(link.proofs.id, link.proofs.token)).toMatchObject({
      sent: { txHash: "0xabc", escrowAddress: "0x123" },
    })
    await expect(serveLocalHandoff({ ...request, txHash: "0xdef" }, wallet)).rejects.toThrow(
      "already has a transaction",
    )
  })
  it("refuses an expired funding window", async () => {
    const input = draft()
    input.link.expiresAt = Date.now() - 1
    const link = await keepLocalHandoff(input)
    await expect(serveLocalHandoff({ type: "INVOICE_HANDOFF_READ", ...link.proofs }, wallet)).rejects.toThrow("expired")
  })

  it("serves the wallet the setting names, and no longer the build's default", async () => {
    const link = await keepLocalHandoff(draft())
    const request = { type: "INVOICE_HANDOFF_READ", ...link.proofs }
    await writeWalletOrigin("http://localhost:4173/")
    await expect(serveLocalHandoff(request, wallet)).rejects.toThrow("Wallet origin refused")
    await expect(serveLocalHandoff(request, { url: "http://localhost:4173/invoice-pay#x" })).resolves.toBeTruthy()
    await writeWalletOrigin(null)
    await expect(serveLocalHandoff(request, wallet)).resolves.toBeTruthy()
  })
})

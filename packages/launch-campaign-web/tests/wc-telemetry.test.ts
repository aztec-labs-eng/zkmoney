import { describe, expect, it, vi } from "vitest"
import { installWcBlock, isBlockedWcUrl } from "../src/wallet/block-wc-telemetry"

describe("WalletConnect telemetry block", () => {
  it("classifies the address-leaking hosts", () => {
    expect(isBlockedWcUrl("https://pulse.walletconnect.org/e?projectId=x")).toBe(true)
    expect(isBlockedWcUrl("https://rpc.walletconnect.org/v1/identity/0xabc")).toBe(true)
    expect(isBlockedWcUrl("wss://relay.walletconnect.com")).toBe(false)
    expect(isBlockedWcUrl("https://api.web3modal.org/getWallets")).toBe(false)
  })

  it("drops blocked fetches without hitting the network and passes others through", async () => {
    const original = vi.fn(async () => new Response("real"))
    const scope = { fetch: original as unknown as typeof fetch }
    installWcBlock(scope)

    const blocked = await scope.fetch("https://pulse.walletconnect.org/batch")
    expect(blocked.status).toBe(204)
    expect(original).not.toHaveBeenCalled()

    await scope.fetch("https://example.org/fine")
    expect(original).toHaveBeenCalledOnce()

    // Request objects (how WC Core calls fetch) are unwrapped too.
    const viaRequest = await scope.fetch(new Request("https://rpc.walletconnect.org/v1?x=1"))
    expect(viaRequest.status).toBe(204)
    expect(original).toHaveBeenCalledOnce()
  })

  it("swallows blocked sendBeacon calls while reporting success", () => {
    const originalBeacon = vi.fn((_url: string | URL, _data?: BodyInit | null) => true)
    const scope = {
      fetch: (async () => new Response()) as typeof fetch,
      navigator: { sendBeacon: originalBeacon },
    }
    installWcBlock(scope)

    expect(scope.navigator.sendBeacon("https://pulse.walletconnect.org/e", "payload")).toBe(true)
    expect(originalBeacon).not.toHaveBeenCalled()

    scope.navigator.sendBeacon("https://example.org/analytics")
    expect(originalBeacon).toHaveBeenCalledOnce()
  })
})

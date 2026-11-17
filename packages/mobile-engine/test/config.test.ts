import { Network } from "@obsidion/core/constants"
import { describe, expect, it } from "vitest"
import { mintOrigin, readEngineConfig } from "../src/app/config"

const origin = (network: Network, linkOrigin?: string) =>
  mintOrigin(readEngineConfig({ VITE_NETWORK: network, VITE_LINK_ORIGIN: linkOrigin }), network)

describe("the host links are minted on", () => {
  it.each([
    { build: "staging", network: Network.TESTNET, host: "https://wallet.staging.zk.money" },
    { build: "production", network: Network.MAINNET, host: "https://wallet.zk.money" },
  ])("is the $build wallet, whose association file lists the app", ({ network, host }) => {
    expect(origin(network)).toBe(host)
    expect(origin(network, `${host}/`)).toBe(host)
  })

  it("is the one a sandbox build names", () => {
    expect(origin(Network.SANDBOX, "http://localhost:5173/")).toBe("http://localhost:5173")
    expect(origin(Network.SANDBOX)).toBe("https://wallet.staging.zk.money")
  })

  it.each([Network.TESTNET, Network.MAINNET])(
    "fails a %s build that names another, whose links would open in the browser",
    (network) => {
      expect(() => origin(network, "https://zk.money")).toThrow(
        expect.objectContaining({ code: "config.invalid" }),
      )
    },
  )
})

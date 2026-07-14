import { describe, expect, it } from "vitest"
import {
  buildNetworks,
  ConfigError,
  ensRpcUrl,
  loadNetworks,
  privateKeyFor,
  rpcUrlFor,
} from "./config.js"

const VALID = {
  networks: {
    sepolia: {
      chainId: 11155111,
      name: "Sepolia",
      mode: "mint",
      tokenSymbol: "TST",
      tokenAddress: "0x6b9ef1a089feeff90695ac7cf19be39f4b8a0334",
      tokenDecimals: 18,
      amount: "1000",
      requireAuth: false,
      cooldownSeconds: 60,
      explorerBaseUrl: "https://sepolia.etherscan.io",
    },
    mainnet: {
      chainId: 1,
      name: "Ethereum Mainnet",
      mode: "transfer",
      tokenSymbol: "BOLD",
      tokenAddress: "0x6440f144b7e50d6a8439336510312d2f54beb01d",
      tokenDecimals: 18,
      amount: "5",
      requireAuth: false,
      cooldownSeconds: 600,
      explorerBaseUrl: "https://etherscan.io",
    },
  },
}

describe("buildNetworks", () => {
  it("parses a valid config", () => {
    const networks = buildNetworks(VALID, {})
    expect(networks.map((n) => n.id)).toEqual(["sepolia", "mainnet"])
    expect(networks[0].mode).toBe("mint")
    expect(networks[0].contractAddress).toBe(networks[0].tokenAddress)
  })

  it("forces requireAuth for transfer mode even when config says false", () => {
    const networks = buildNetworks(VALID, {})
    expect(networks.find((n) => n.id === "mainnet")?.requireAuth).toBe(true)
    expect(networks.find((n) => n.id === "sepolia")?.requireAuth).toBe(false)
  })

  it("treats empty env values as unset (copied .env.example)", () => {
    expect(() => buildNetworks(VALID, { SEPOLIA_TOKEN_ADDRESS: "" })).not.toThrow()
    expect(rpcUrlFor({ id: "sepolia", chainId: 11155111 }, { SEPOLIA_RPC_URL: "" })).toContain(
      "publicnode.com",
    )
  })

  it("hard-errors on the retired <ID>_TOKEN_ADDRESS env override", () => {
    expect(() =>
      buildNetworks(VALID, { SEPOLIA_TOKEN_ADDRESS: "0x000000000000000000000000000000000000dEaD" }),
    ).toThrow(/SEPOLIA_TOKEN_ADDRESS is not supported/)
  })

  it("hard-errors on the retired config.json rpcUrl field", () => {
    const bad = structuredClone(VALID) as Record<string, any>
    bad.networks.sepolia.rpcUrl = "https://alchemy.example"
    expect(() => buildNetworks(bad, {})).toThrow(/set SEPOLIA_RPC_URL in the environment/)
  })

  it("supports a separate contractAddress", () => {
    const custom = structuredClone(VALID) as Record<string, any>
    custom.networks.sepolia.contractAddress = "0x000000000000000000000000000000000000bEEF"
    const networks = buildNetworks(custom, {})
    expect(networks.find((n) => n.id === "sepolia")?.contractAddress).toBe(
      "0x000000000000000000000000000000000000beef",
    )
  })

  it.each([
    ["tokenAddress", "not-an-address"],
    ["amount", "5 BOLD"],
    ["mode", "airdrop"],
    ["tokenDecimals", 1.5],
    ["explorerBaseUrl", "http://etherscan.io"],
  ])("rejects invalid %s", (field, value) => {
    const bad = structuredClone(VALID) as Record<string, any>
    bad.networks.sepolia[field] = value
    expect(() => buildNetworks(bad, {})).toThrow(ConfigError)
  })

  it("rejects a config without networks", () => {
    expect(() => buildNetworks({}, {})).toThrow(ConfigError)
    expect(() => buildNetworks(null, {})).toThrow(ConfigError)
  })
})

describe("loadNetworks (real config.json)", () => {
  it("parses and keeps the transfer-mode auth invariant", () => {
    const networks = loadNetworks({})
    const sepolia = networks.find((n) => n.id === "sepolia")
    const mainnet = networks.find((n) => n.id === "mainnet")
    expect(sepolia?.mode).toBe("mint")
    expect(mainnet?.mode).toBe("transfer")
    expect(mainnet?.requireAuth).toBe(true)
  })
})

describe("privateKeyFor", () => {
  const key = `0x${"11".repeat(32)}`

  it("reads the per-network env var", () => {
    expect(privateKeyFor("sepolia", { SEPOLIA_FAUCET_PRIVATE_KEY: key })).toBe(key)
    expect(privateKeyFor("mainnet", { MAINNET_FAUCET_PRIVATE_KEY: key })).toBe(key)
  })

  it("rejects missing or malformed keys", () => {
    expect(() => privateKeyFor("sepolia", {})).toThrow(ConfigError)
    expect(() => privateKeyFor("sepolia", { SEPOLIA_FAUCET_PRIVATE_KEY: "0x1234" })).toThrow(
      ConfigError,
    )
  })
})

describe("rpcUrlFor", () => {
  it("prefers the env endpoint, then the public default", () => {
    const net = { id: "sepolia", chainId: 11155111 }
    expect(rpcUrlFor(net, { SEPOLIA_RPC_URL: "https://rpc.example" })).toBe("https://rpc.example")
    expect(rpcUrlFor(net, {})).toContain("publicnode.com")
  })

  it("throws for an unknown chain with no override", () => {
    expect(() => rpcUrlFor({ id: "foo", chainId: 424242 }, {})).toThrow(ConfigError)
  })
})

describe("ensRpcUrl", () => {
  it("uses ENS_RPC_URL, falling back to the public mainnet default", () => {
    expect(ensRpcUrl({ ENS_RPC_URL: "https://mainnet.example" })).toBe("https://mainnet.example")
    expect(ensRpcUrl({})).toContain("publicnode.com")
    expect(ensRpcUrl({ ENS_RPC_URL: "" })).toContain("publicnode.com")
  })
})

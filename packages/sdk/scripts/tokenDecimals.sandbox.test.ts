import { describe, it, expect } from "vitest"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { Network, tokenDecimalsForNetwork } from "@obsidion/core/constants"
import { TokenService } from "../src/services/TokenService.js"

describe("tokenDecimalsForNetwork (core source)", () => {
  it("resolves 18 on every network", () => {
    expect(tokenDecimalsForNetwork(Network.SANDBOX)).toBe(18)
    expect(tokenDecimalsForNetwork(Network.TESTNET)).toBe(18)
    expect(tokenDecimalsForNetwork(Network.MAINNET)).toBe(18)
  })
})

// Build a TokenService bound to a stub ContractService so the network-aware
// decimals path (fetchTokenInformation / parseAmount / formatAmount) can be
// exercised without a PXE. Only the fields those methods touch are set.
function makeTokenService(network: Network): TokenService {
  const svc = Object.create(TokenService.prototype) as any
  svc.wallet = {}
  svc.account = {}
  svc.contractAddress = AztecAddress.fromBigInt(1n)
  svc.contractService = { getNetwork: () => network }
  return svc as TokenService
}

describe("TokenService amounts (18-dp on every network)", () => {
  it("fetchTokenInformation reports 18 decimals", async () => {
    expect((await makeTokenService(Network.SANDBOX).fetchTokenInformation()).decimals).toBe(18)
    expect((await makeTokenService(Network.TESTNET).fetchTokenInformation()).decimals).toBe(18)
  })

  it("parseAmount/formatAmount round-trip at 18-dp on sandbox", async () => {
    const svc = makeTokenService(Network.SANDBOX)
    expect(await svc.parseAmount("1.5")).toBe(1_500_000_000_000_000_000n)
    expect(await svc.formatAmount(1_500_000_000_000_000_000n)).toBe("1.5")
  })

  it("parseAmount/formatAmount round-trip at 18-dp on testnet", async () => {
    const svc = makeTokenService(Network.TESTNET)
    expect(await svc.parseAmount("1.5")).toBe(1_500_000_000_000_000_000n)
    expect(await svc.formatAmount(1_500_000_000_000_000_000n)).toBe("1.5")
  })
})

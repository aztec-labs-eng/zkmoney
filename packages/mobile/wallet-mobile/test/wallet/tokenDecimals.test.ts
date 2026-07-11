import { describe, expect, it } from "vitest"
import type { Address } from "viem"
import type { RequestBroadcaster } from "@obsidion/front-core"
import { Network, tokenDecimalsForNetwork } from "@obsidion/core/constants"

import { buildErc20TransferUri } from "../../src/wallet/eip681"
import { createRequestAnnounce } from "../../src/backend/xmtp/RequestDeliveryAdapter"
import type { PaymentRequest } from "../../src/utils/requestStorage"

// The mobile `TOKEN_DECIMALS` const the amount constructors read is
// `tokenDecimalsForNetwork(NETWORK)`. The nested mobile workspace resolves
// @obsidion/core directly (no override), so resolving that helper through the
// mobile module graph is the ONE place the flat-18 flip is proven end-to-end for
// the app's amount math — the SDK/front-core suites cannot reach this resolution.
// Every constructor assertion feeds the REAL resolved value (not a literal 18),
// so a mis-wired 6 would fail here.
describe("mobile amount constructors (flat-18)", () => {
  const DECIMALS = tokenDecimalsForNetwork(Network.TESTNET)
  const TOKEN = "0x6b9ef1a089feeff90695ac7cf19be39f4b8a0334" as Address
  const RECIPIENT = "0x000000000000000000000000000000000000dEaD" as Address

  it("resolves 18 for every network through the mobile module graph", () => {
    expect(tokenDecimalsForNetwork(Network.SANDBOX)).toBe(18)
    expect(tokenDecimalsForNetwork(Network.TESTNET)).toBe(18)
    expect(tokenDecimalsForNetwork(Network.MAINNET)).toBe(18)
  })

  it("EIP-681 transfer URI scales by the resolved decimals to exact 18-dp base units", () => {
    const whole = buildErc20TransferUri({
      token: TOKEN,
      chainId: 11155111,
      to: RECIPIENT,
      amount: "5",
      decimals: DECIMALS,
    })
    expect(whole).toContain("uint256=5000000000000000000")

    const fractional = buildErc20TransferUri({
      token: TOKEN,
      chainId: 11155111,
      to: RECIPIENT,
      amount: "5.25",
      decimals: DECIMALS,
    })
    expect(fractional).toContain("uint256=5250000000000000000")
  })

  it("deposit fee-floor scaling yields exact 18-dp base units", () => {
    // Mirrors useSIPADepositFlow / useReceiveFromEth / useReceiveMoneyLink:
    // BigInt(Math.round(Number(amount) * 10 ** decimals)).
    expect(BigInt(Math.round(Number("5") * 10 ** DECIMALS))).toBe(5_000_000_000_000_000_000n)
  })

  it("request delivery announces the exact 18-dp atomic amount from token.decimals", async () => {
    let announced: string | bigint | undefined
    const broadcaster = {
      announce: async (input: { amountAtomic: string | bigint }) => {
        announced = input.amountAtomic
        return { status: "sent" as const, messageId: "m1" }
      },
    } as unknown as RequestBroadcaster

    const announce = createRequestAnnounce({
      broadcaster,
      resolveXmtpAddress: async () => "0xabc",
      currentAccount: async () => ({ tag: "alice", rollupId: "0xrollup" }),
      getToken: async () => ({ address: TOKEN, symbol: "USDC", decimals: DECIMALS }),
      logger: { log: () => {}, warn: () => {} },
    })

    const request: PaymentRequest = {
      id: "req-1",
      contactTag: "bob",
      amount: 5,
      asset: "USDC",
      direction: "outgoing",
      status: "pending",
      createdAt: 0,
      kind: "contact",
    }
    await announce(request)

    expect(announced).toBe("5000000000000000000")
  })
})

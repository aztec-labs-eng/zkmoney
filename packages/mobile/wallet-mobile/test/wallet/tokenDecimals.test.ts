import { describe, expect, it } from "vitest"
import { parseUnits, type Address } from "viem"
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

  it("fee-floor comparison scales by the resolved decimals", () => {
    // useSIPADepositFlow / useReceiveFromEth gate on
    // BigInt(Math.round(Number(amount) * 10 ** decimals)) > feeFloor — a coarse
    // threshold check, not the on-chain amount (that goes through parseUnits).
    expect(BigInt(Math.round(Number("5") * 10 ** DECIMALS))).toBe(5_000_000_000_000_000_000n)
  })

  const makeAnnounce = () => {
    const announced = { value: undefined as string | bigint | undefined }
    const broadcaster = {
      announce: async (input: { amountAtomic: string | bigint }) => {
        announced.value = input.amountAtomic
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
    return { announce, announced }
  }

  const baseRequest = (over: Partial<PaymentRequest>): PaymentRequest => ({
    id: "req-1",
    contactTag: "bob",
    amount: 5,
    asset: "USDC",
    direction: "outgoing",
    status: "pending",
    createdAt: 0,
    kind: "contact",
    ...over,
  })

  it("request delivery falls back to float scaling for legacy rows without amountAtomic", async () => {
    // Pre-cutover rows carry only the USD number; the adapter derives atomic
    // units from it. Whole amounts are exact under the float path.
    const { announce, announced } = makeAnnounce()
    await announce(baseRequest({ amount: 5 }))
    expect(announced.value).toBe("5000000000000000000")
  })

  it("request delivery broadcasts a precomputed atomic amount verbatim", async () => {
    // The origin now stamps an exact amountAtomic; delivery passes it through.
    const { announce, announced } = makeAnnounce()
    await announce(baseRequest({ amount: 0.07, amountAtomic: "70000000000000000" }))
    expect(announced.value).toBe("70000000000000000")
  })

  it("the origin computes a fractional atomic amount exactly, not via float", () => {
    // handleConfirmRequest stamps parseUnits(String(amount)) — exact at 18 dp,
    // where Math.round(amount * 10 ** dp) drifts by a few base units.
    expect(parseUnits(String(0.07), DECIMALS).toString()).toBe("70000000000000000")
    expect(BigInt(Math.round(0.07 * 10 ** DECIMALS)).toString()).not.toBe("70000000000000000")
  })
})

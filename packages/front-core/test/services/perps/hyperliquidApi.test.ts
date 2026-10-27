// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest"
import { recoverTypedDataAddress, type Hex } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import {
  HyperliquidActionError,
  fetchHyperliquidAccountState,
  hyperliquidApi,
  signSendToEvm,
  signUsdClassTransfer,
  submitHyperliquidAction,
  usdcAmountString,
} from "../../../src/core/services/perps/hyperliquidApi"

const key = privateKeyToAccount(`0x${"11".repeat(32)}`)
const api = hyperliquidApi("Testnet", "https://hl.test")
const RECIPIENT = `0x${"de".repeat(20)}` as const

const domain = {
  name: "HyperliquidSignTransaction",
  version: "1",
  chainId: 42161,
  verifyingContract: "0x0000000000000000000000000000000000000000",
} as const

function signatureHex({ r, s, v }: { r: Hex; s: Hex; v: number }): Hex {
  return `${r}${s.slice(2)}${v.toString(16)}` as Hex
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe("usdcAmountString", () => {
  it("writes USDC units as Hyperliquid's decimal string", () => {
    expect(usdcAmountString(10_000_000n)).toBe("10")
    expect(usdcAmountString(1_500_000n)).toBe("1.5")
    expect(usdcAmountString(1n)).toBe("0.000001")
    expect(() => usdcAmountString(0n)).toThrow("positive")
  })
})

describe("signSendToEvm", () => {
  it("signs Circle's SendToEvmWithData type with the Hyperliquid key, forwarding to the deposit address", async () => {
    const signed = await signSendToEvm(api, key, {
      amount: 25_000_000n,
      from: "perp",
      recipient: RECIPIENT,
      destinationDomain: 0,
      nonce: 1_700_000_000_000,
    })

    expect(signed.action).toEqual({
      type: "sendToEvmWithData",
      signatureChainId: "0xa4b1",
      hyperliquidChain: "Testnet",
      token: "USDC",
      amount: "25",
      sourceDex: "",
      destinationRecipient: RECIPIENT,
      addressEncoding: "hex",
      destinationChainId: 0,
      gasLimit: 200_000,
      data: "0x",
      nonce: 1_700_000_000_000,
    })
    const signer = await recoverTypedDataAddress({
      domain,
      types: {
        "HyperliquidTransaction:SendToEvmWithData": [
          { name: "hyperliquidChain", type: "string" },
          { name: "token", type: "string" },
          { name: "amount", type: "string" },
          { name: "sourceDex", type: "string" },
          { name: "destinationRecipient", type: "string" },
          { name: "addressEncoding", type: "string" },
          { name: "destinationChainId", type: "uint32" },
          { name: "gasLimit", type: "uint64" },
          { name: "data", type: "bytes" },
          { name: "nonce", type: "uint64" },
        ],
      },
      primaryType: "HyperliquidTransaction:SendToEvmWithData",
      message: {
        hyperliquidChain: "Testnet",
        token: "USDC",
        amount: "25",
        sourceDex: "",
        destinationRecipient: RECIPIENT,
        addressEncoding: "hex",
        destinationChainId: 0,
        gasLimit: 200_000n,
        data: "0x",
        nonce: 1_700_000_000_000n,
      },
      signature: signatureHex(signed.signature),
    })
    expect(signer).toBe(key.address)
  })

  it("names the spot balance as its source when asked", async () => {
    const signed = await signSendToEvm(api, key, {
      amount: 2_000_000n,
      from: "spot",
      recipient: RECIPIENT,
      destinationDomain: 0,
      nonce: 1,
    })
    expect(signed.action.sourceDex).toBe("spot")
  })
})

describe("signUsdClassTransfer", () => {
  it("signs a move from spot to perp", async () => {
    const signed = await signUsdClassTransfer(api, key, {
      amount: 5_000_000n,
      toPerp: true,
      nonce: 9,
    })

    expect(signed.action).toMatchObject({
      type: "usdClassTransfer",
      amount: "5",
      toPerp: true,
      nonce: 9,
    })
    const signer = await recoverTypedDataAddress({
      domain,
      types: {
        "HyperliquidTransaction:UsdClassTransfer": [
          { name: "hyperliquidChain", type: "string" },
          { name: "amount", type: "string" },
          { name: "toPerp", type: "bool" },
          { name: "nonce", type: "uint64" },
        ],
      },
      primaryType: "HyperliquidTransaction:UsdClassTransfer",
      message: { hyperliquidChain: "Testnet", amount: "5", toPerp: true, nonce: 9n },
      signature: signatureHex(signed.signature),
    })
    expect(signer).toBe(key.address)
  })
})

describe("fetchHyperliquidAccountState", () => {
  it("reads the account's role, perp margin, positions and spot USDC", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      const { type } = JSON.parse(String(init!.body)) as { type: string }
      const bodies: Record<string, unknown> = {
        userRole: { role: "user" },
        clearinghouseState: {
          marginSummary: { accountValue: "120.5" },
          withdrawable: "80.25",
          assetPositions: [
            {
              position: {
                coin: "ETH",
                szi: "-0.1",
                entryPx: "3000.0",
                positionValue: "301.2",
                unrealizedPnl: "-1.2",
                liquidationPx: "3900.0",
                leverage: { type: "cross", value: 5 },
              },
            },
          ],
        },
        spotClearinghouseState: { balances: [{ coin: "USDC", total: "4.5", hold: "0" }] },
      }
      return new Response(JSON.stringify(bodies[type]), { status: 200 })
    })

    const state = await fetchHyperliquidAccountState(api, key.address)

    expect(fetchSpy.mock.calls.every(([url]) => url === "https://hl.test/info")).toBe(true)
    expect(state).toEqual({
      exists: true,
      perpEquity: "120.5",
      perpWithdrawable: "80.25",
      spotUsdc: "4.5",
      positions: [
        {
          coin: "ETH",
          size: "-0.1",
          entryPrice: "3000.0",
          positionValue: "301.2",
          unrealizedPnl: "-1.2",
          liquidationPrice: "3900.0",
          leverage: 5,
        },
      ],
    })
  })
})

describe("submitHyperliquidAction", () => {
  const action = { action: {}, nonce: 1, signature: { r: "0x1" as Hex, s: "0x2" as Hex, v: 27 } }

  it("posts the signed action to the exchange endpoint", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(JSON.stringify({ status: "ok" }), { status: 200 }))

    await submitHyperliquidAction(api, action)

    expect(fetchSpy.mock.calls[0]![0]).toBe("https://hl.test/exchange")
    expect(JSON.parse(String(fetchSpy.mock.calls[0]![1]!.body))).toEqual(action)
  })

  it("throws Hyperliquid's refusal", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ status: "err", response: "Insufficient balance" }), {
        status: 200,
      }),
    )

    await expect(submitHyperliquidAction(api, action)).rejects.toBeInstanceOf(
      HyperliquidActionError,
    )
  })
})

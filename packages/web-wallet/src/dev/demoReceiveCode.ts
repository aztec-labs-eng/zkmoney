/**
 * Dev demo: Receive's code without a wallet. The deposit fixture address stands in for the
 * account's own, and the request is minted but not stored. The token stands in too: the L2 fixture is not a field.
 */
import { mintRequestLink, randomCodeRequestId, type ReceiveCodes } from "@obsidion/front-core"
import { receiveCodeId, type CodeDeps } from "@obsidion/wallet-features/receive/receiveCode"
import type { CodePayment } from "@obsidion/wallet-features/flows/receive/watchRequestPayment"
import { demoDepositAddress } from "./demoDeposit"

export function demoCodeDeps(tag: string, codes: ReceiveCodes, now: () => number): CodeDeps {
  return {
    codes,
    id: receiveCodeId("demo", tag),
    readyAddress: async () => ({
      address: demoDepositAddress(tag).address,
      day: Math.floor(now() / 86_400_000),
    }),
    mint: async (args) =>
      mintRequestLink({
        requestId: randomCodeRequestId(),
        compact: true,
        sipaDeployment: "0x0de70de7",
        requesterTag: tag,
        tokenAddress: `0x0${"5c".repeat(31)}c`,
        tokenDecimals: 6,
        tokenSymbol: "USDC",
        networkId: `0x${"de".repeat(20)}`,
        baseUrl: location.origin,
        ...args,
      }),
    cancel: async () => {},
    list: async () => {},
    paid: async () => false,
  }
}

/** What a mock code was paid: $12.50. */
const PAID = { atomic: 12_500_000_000_000_000_000n, decimals: 18 }

/** `?mock=paid` or `?mock=onchain` shows a paid code, for reviewing frames 5 and 6. */
export function demoPayment(search: string): CodePayment | undefined {
  const mock = new URLSearchParams(search).get("mock")
  if (mock === "paid")
    return { via: "private", amount: PAID, payer: "@bob", added: true, hadAddress: true }
  if (mock === "onchain") return { via: "ethereum", amount: PAID, hadAddress: true }
  return undefined
}

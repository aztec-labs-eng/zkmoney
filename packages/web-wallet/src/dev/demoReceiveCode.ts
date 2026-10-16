/** Dev Receive uses fixture addresses and tokens, with requests saved in the demo wallet. */
import { mintRequestLink, randomCodeRequestId, RequestStorage } from "@obsidion/front-core"
import { receiveCodeKey, type CodeDeps } from "../features/receive/receiveCode"
import type { CodePayment } from "../features/receive/useReceiveCode"
import { demoDepositAddress } from "./demoDeposit"
import { DEMO_L2_ADDRESS } from "./demoFixtures"

export function demoCodeDeps(tag: string): CodeDeps {
  return {
    key: receiveCodeKey("demo", tag),
    readyAddress: async () => ({
      address: demoDepositAddress(tag).address,
      day: Math.floor(Date.now() / 86_400_000),
    }),
    mint: async (args) => {
      const minted = mintRequestLink({
        requestId: randomCodeRequestId(),
        compact: true,
        sipaDeployment: "0x0de70de7",
        requesterTag: tag,
        requesterAddress: DEMO_L2_ADDRESS,
        tokenAddress: `0x0${"5c".repeat(31)}c`,
        tokenDecimals: 6,
        tokenSymbol: "USDC",
        networkId: `0x${"de".repeat(20)}`,
        baseUrl: location.origin,
        ...args,
      })
      await RequestStorage.get().add(minted.row)
      return minted
    },
    cancel: (id) => RequestStorage.get().applyStatus(id, "cancelled"),
    paid: async () => false,
  }
}

/** `?mock=paid` or `?mock=onchain` shows a paid code, for reviewing frames 5 and 6. */
export function demoPayment(search: string): CodePayment | undefined {
  const mock = new URLSearchParams(search).get("mock")
  if (mock === "paid")
    return { via: "private", amount: 12.5, payer: "@bob", added: true, hadAddress: true }
  if (mock === "onchain") return { via: "ethereum", amount: 12.5, hadAddress: true }
  return undefined
}

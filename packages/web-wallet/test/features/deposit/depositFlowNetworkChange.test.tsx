/**
 * The deposit flow's network change from an open sheet: it opens a wallet's send only on a network
 * where the wallet can send, and otherwise leaves the method step, which says why.
 */
import { act, useState } from "react"
import type { Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import type { AcrossChain } from "@obsidion/config-client"
import type { DepositTokenOption } from "@obsidion/front-core"
import type { BridgeRoute } from "@obsidion/wallet-features/flows/deposit/bridgeChains"
import { DepositFlow } from "../../../src/ui/deposit/DepositFlow/DepositFlow"
import { closeTestSession, pageRoot } from "../../support/page"

const { openTestSession } = await import("../../support/session")

const L1 = 31337
const BASE = 8453
const TOKEN = `0x${"da".repeat(20)}`
const token = {
  address: TOKEN,
  symbol: "TEST",
  decimals: 18,
  icon: "",
  settlesIn: TOKEN,
  swapped: false,
} as unknown as DepositTokenOption
const onBase = { symbol: "TEST", address: `0x${"ba".repeat(20)}` }
const routes = [
  { chain: { chainId: BASE, name: "Base", etaMinutes: 2, in: [onBase] }, tokens: [onBase] },
] as unknown as BridgeRoute<AcrossChain>[]

/** The flow over an address sheet that closes when the network changes, as the pay sheet's does. */
function Flow({ bridgeReady }: { bridgeReady: boolean }) {
  const [address, setAddress] = useState(true)
  const [wallet, setWallet] = useState<string>()
  if (wallet) return <div data-testid="wallet-sheet">{wallet}</div>
  return (
    <DepositFlow
      l1ChainId={L1}
      chainName="Ethereum"
      coins={[token]}
      token={token}
      onPickToken={() => {}}
      routes={routes}
      steps={["pick", "method"]}
      labels={{ walletBlocked: "off" }}
      fundReady
      bridgeReady={bridgeReady}
      addressReady
      onAddress={() => {}}
      onWallet={setWallet}
      sheet={(nav) =>
        address
          ? {
              key: "address",
              node: nav.crumb(false),
              onOrigin: () => {
                setAddress(false)
                return "closed"
              },
            }
          : undefined
      }
      onClose={() => {}}
    />
  )
}

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  openTestSession()
  container = document.createElement("div")
  document.body.appendChild(container)
  root = pageRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  closeTestSession()
})

const byTestId = (id: string) => document.querySelector<HTMLElement>(`[data-testid='${id}']`)
const click = (id: string) =>
  act(async () => {
    byTestId(id)!.dispatchEvent(new MouseEvent("click", { bubbles: true }))
  })

describe("a network change from the address sheet", () => {
  it("opens the wallet's bridge where it can bridge", async () => {
    await act(async () => root.render(<Flow bridgeReady />))
    await click("deposit-crumb")
    await click(`deposit-chain-${BASE}`)
    await click("picker-TEST")
    expect(byTestId("wallet-sheet")?.textContent).toBe("bridge")
  })

  it("leaves the method step, with the wallet off and why, where it cannot", async () => {
    await act(async () => root.render(<Flow bridgeReady={false} />))
    await click("deposit-crumb")
    await click(`deposit-chain-${BASE}`)
    await click("picker-TEST")
    expect(byTestId("wallet-sheet")).toBeNull()
    expect(byTestId("deposit-method-wallet")).toHaveProperty("disabled", true)
    expect(byTestId("deposit-method-wallet-off")).not.toBeNull()
  })
})

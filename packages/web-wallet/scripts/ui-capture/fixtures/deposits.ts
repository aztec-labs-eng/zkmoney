import * as actual from "@obsidion/wallet-features/flows/deposit/fundDeposit"
import { formatUnits } from "viem"
import { DEMO_DEPOSIT_FEE } from "../../../src/dev/fakeL1Rpc"
import { fixtureState, operation, pause } from "./control"
import { SIPA, TX_HASH } from "./data"
import { desktopState, sendUnresolved } from "./desktop"
import { WalletError } from "@obsidion/core/errors"
export * from "@obsidion/wallet-features/flows/deposit/fundDeposit"

const address = { address: SIPA, name: "demo.sandbox.oxide" }
const submissionFor = (target: string) => target.slice(2, 34).toLowerCase()

export const fundDeposit: typeof actual.fundDeposit = async (params, deps) => {
  if (!fixtureState()) return actual.fundDeposit(params, deps)
  if (desktopState()) {
    const feeDisplay = formatUnits(DEMO_DEPOSIT_FEE, 18)
    await params.preflight({ feeDisplay })
    params.onStage?.("awaiting-browser")
    await pause()
    await params.preflight({ feeDisplay })
    await params.beforeApprove?.(submissionFor(params.target.address))
    sendUnresolved(params.target.address)
    throw new WalletError("desktop.sendUnresolved", "Capture: approved without a hash")
  }
  params.onStage?.("connecting")
  await operation("deposit")
  params.onStage?.("sending")
  await pause()
  params.onSubmitted?.(TX_HASH as `0x${string}`)
  params.onStage?.("confirming")
  await pause(2000)
  return { ...address, txHash: TX_HASH as `0x${string}` }
}

import * as actual from "../../../src/dev/demoDeposit"
import { fixtureState } from "./control"
import { desktopState, nextPooledAddress } from "./desktop"
export * from "../../../src/dev/demoDeposit"

// Demo mode shows this address instead of a pooled one; the desktop fixture keeps the pool's order.
// `publishing` shows it with its broadcast still owed, for the status row.
export const demoDepositAddress: typeof actual.demoDepositAddress = (tag) => {
  const demo = actual.demoDepositAddress(tag)
  if (fixtureState() === "publishing") return { ...demo, publishing: true } as typeof demo
  return desktopState() ? { ...demo, address: nextPooledAddress() } : demo
}

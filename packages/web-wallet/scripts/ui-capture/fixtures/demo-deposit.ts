import * as actual from "../../../src/dev/demoDeposit"
import { desktopState, nextAddress } from "./desktop"
export * from "../../../src/dev/demoDeposit"

// Demo mode shows this address instead of a derived one; the desktop fixture keeps its order.
export const demoDepositAddress: typeof actual.demoDepositAddress = (tag) => {
  const demo = actual.demoDepositAddress(tag)
  return desktopState() ? { ...demo, address: nextAddress() } : demo
}

import { deviceStorage } from "./rollupStorage"

const KEY = "webwallet.deposit.lastNetwork"

/** The network this browser last picked to deposit from, preselected next time. */
export function lastDepositNetwork(): number | undefined {
  try {
    const id = Number(deviceStorage.getItem(KEY))
    return Number.isSafeInteger(id) && id > 0 ? id : undefined
  } catch {
    return undefined
  }
}

export function rememberDepositNetwork(chainId: number): void {
  try {
    deviceStorage.setItem(KEY, String(chainId))
  } catch {
    // A browser without storage starts the picker blank.
  }
}

import { CompleteAddress, PXE } from "@aztec/circuit-types"
import { TypedEip1193Provider } from "./types.js"
import { AsyncOrSync } from "ts-essentials"

/**
 * @template T
 * @param {() => T} fn
 */
export function lazyValue(fn: () => any) {
  /** @type T */
  let value: any
  let initialized = false
  return () => {
    if (!initialized) {
      initialized = true
      value = fn()
    }
    return value
  }
}

// export async function accountFromCompleteAddress(
//   provider: TypedEip1193Provider,
//   address: CompleteAddress,
// ) {
//   const { PopupWallet } = await import("./exports/popupAccount.js")
//   return new PopupWallet(provider, address)
// }

export function resolvePxe(getPxe: PXE | (() => AsyncOrSync<PXE>)) {
  const getPxe2 = lazyValue(typeof getPxe === "function" ? getPxe : () => getPxe)
  return lazyValue(async () => {
    const { waitForPXE } = await import("@aztec/aztec.js")
    const pxe = await getPxe2()
    await waitForPXE(pxe)
    return pxe
  })
}

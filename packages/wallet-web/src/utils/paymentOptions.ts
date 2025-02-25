import { GasSettings } from "@aztec/circuits.js"
import { AccountWallet, FeeJuicePaymentMethod, PXE, SendMethodOptions } from "@aztec/aztec.js"
import { AddressStorage } from "src/backend"
import { assert } from "ts-essentials"

export async function getPaymentOptions(pxe: PXE | AccountWallet) {
  const fpcAddress = await AddressStorage.getFpcAddress()
  assert(fpcAddress, "FPC address not found")
  // TODO: deploy fpc contract if not found?
  const paymentMethod = new FeeJuicePaymentMethod(fpcAddress)
  const gasSettings = GasSettings.default({
    maxFeesPerGas: await pxe.getCurrentBaseFees(),
  })
  const options: SendMethodOptions = {
    fee: { paymentMethod, gasSettings },
  }
  return options
}

import { AccountWallet, PXE, SendMethodOptions } from "@aztec/aztec.js"
import { GasSettings } from "@aztec/stdlib/gas"
import { AddressStorage } from "src/backend"
import { assert } from "ts-essentials"
import { ObsidionFeeJuicePaymentMethod } from "@obsidion/kernel"

export async function getPaymentOptions(pxe: PXE | AccountWallet) {
  const fpcAddress = await AddressStorage.getFpcAddress()
  assert(fpcAddress, "FPC address not found")

  console.log("fpcAddress: ", fpcAddress.toString())
  const paymentMethod = new ObsidionFeeJuicePaymentMethod(fpcAddress, pxe)
  const gasSettings = GasSettings.default({
    maxFeesPerGas: await pxe.getCurrentBaseFees(),
  })
  const options: SendMethodOptions = {
    fee: { paymentMethod, gasSettings },
  }
  return options
}

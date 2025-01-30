import { GasSettings } from "@aztec/circuits.js"

import {
  AccountWallet,
  AztecAddress,
  FeeJuicePaymentMethod,
  PXE,
  SendMethodOptions,
} from "@aztec/aztec.js"

export async function getPaymentOptions(pxe: PXE | AccountWallet) {
  const fpcAddress = AztecAddress.fromString(localStorage.getItem("fpcAddress")!)
  const paymentMethod = new FeeJuicePaymentMethod(fpcAddress)
  const gasSettings = GasSettings.default({
    maxFeesPerGas: await pxe.getCurrentBaseFees(),
  })
  const options: SendMethodOptions = {
    fee: { paymentMethod, gasSettings },
  }
  return options
}

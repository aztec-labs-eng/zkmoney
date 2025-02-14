import { GasSettings } from "@aztec/circuits.js"
import {
  AccountWallet,
  FeeJuicePaymentMethod,
  NoFeePaymentMethod,
  PXE,
  SendMethodOptions,
} from "@aztec/aztec.js"
import { AddressGetter } from "./AddressGetter"
import { assert } from "ts-essentials"
export async function getPaymentOptions(pxe: PXE | AccountWallet) {
  // const fpcAddress = new AddressGetter().getFpcAddress()
  // assert(fpcAddress, "FPC address not found")
  // // TODO: deploy fpc contract if not found?
  // const paymentMethod = new FeeJuicePaymentMethod(fpcAddress)
  const paymentMethod = new NoFeePaymentMethod()
  const gasSettings = GasSettings.default({
    maxFeesPerGas: await pxe.getCurrentBaseFees(),
  })
  const options: SendMethodOptions = {
    fee: { paymentMethod, gasSettings },
  }
  return options
}

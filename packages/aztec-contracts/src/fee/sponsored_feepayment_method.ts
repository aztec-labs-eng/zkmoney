import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { getDeployedSponsoredFPCAddress } from "./sponsored_fpc.js"
import { PXE } from "@aztec/pxe/server"

export async function getSponsoredFeePaymentMethod(pxe: PXE) {
  const paymentContract = await getDeployedSponsoredFPCAddress(pxe)
  return new SponsoredFeePaymentMethod(paymentContract)
}

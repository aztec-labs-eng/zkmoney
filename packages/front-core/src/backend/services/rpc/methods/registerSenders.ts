import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { PXE } from "@aztec/pxe/client/lazy"

export async function registerSenders(pxe: PXE, senders: string[]) {
  console.log("registering senders...", senders)
  await Promise.all(
    senders.map(async (sender) => {
      const aztecAddress = AztecAddress.fromString(sender)
      if (!(await aztecAddress.isValid())) {
        throw new Error("Invalid address format")
      }
      return await pxe.registerSender(aztecAddress)
    }),
  )
}

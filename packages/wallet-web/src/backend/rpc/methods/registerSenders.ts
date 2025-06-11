import { AztecAddress, PXE } from "@aztec/aztec.js"

export async function registerSenders(pxe: PXE, senders: string[]) {
  console.log("registering senders...", senders)
  await Promise.all(
    senders.map(async (sender) => await pxe.registerSender(AztecAddress.fromString(sender))),
  )
}

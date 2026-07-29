import type { SendInteractionOptions } from "@aztec/aztec.js/contracts"
import { publishContractClass, publishInstance } from "@aztec/aztec.js/deployment"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import {
  PublicChecksArtifact,
  getStandardPublicChecks,
} from "@aztec/standard-contracts/public-checks"
import { STANDARD_PUBLIC_CHECKS_ADDRESS } from "@aztec/standard-contracts/public-checks/constants"
import type { ObsidionWalletBackend } from "@obsidion/sdk/backend"

/** Publishes Aztec PublicChecks (class + instance) if missing; registers on PXE. */
export async function ensurePublicChecksPublished(
  wallet: ObsidionWalletBackend,
  from: AztecAddress,
  sendOptionsFactory?: () => Promise<SendInteractionOptions>,
): Promise<void> {
  const { instance, contractClass } = await getStandardPublicChecks()
  const canonical = STANDARD_PUBLIC_CHECKS_ADDRESS.toString()
  if (!instance.address.equals(STANDARD_PUBLIC_CHECKS_ADDRESS)) {
    throw new Error(
      `PublicChecks instance address drift: expected ${canonical}, got ${instance.address.toString()}`,
    )
  }
  console.log(`   PublicChecks address: ${canonical}`)

  // A bare `{ from }` REPLACES the wallet's default send options rather than merging into them, so
  // the sender would pay from its own fee juice — which a deploy admin doesn't have. An explicit
  // factory (the mainnet PasswordFPC payer) wins; otherwise the wallet defaults route the fee
  // through the funded sponsorFPC the callers set up. Resolved only when something actually needs
  // publishing: with both already on chain there is nothing to pay for, and a narrowly-scoped
  // deploy (`--includes`) never sets an FPC on the wallet, so asking for send options up front
  // would throw on the very path that has no work to do.
  const sendOptions = async () =>
    sendOptionsFactory ? await sendOptionsFactory() : await wallet.getDefaultSendOptions(from)

  if (
    !(await wallet.getContractClassMetadata(contractClass.id)).isContractClassPubliclyRegistered
  ) {
    console.log("   Publishing PublicChecks class...")
    await (await publishContractClass(wallet, PublicChecksArtifact)).send(await sendOptions())
  } else {
    console.log("   PublicChecks class already registered")
  }

  if (!(await wallet.getContractMetadata(instance.address)).isContractPublished) {
    console.log("   Publishing PublicChecks instance...")
    await publishInstance(wallet, instance).send(await sendOptions())
  } else {
    console.log("   PublicChecks instance already published")
  }

  await wallet.registerContract(instance, PublicChecksArtifact)
}

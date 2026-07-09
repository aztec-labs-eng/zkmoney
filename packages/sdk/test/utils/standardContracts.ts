import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { publishContractClass, publishInstance } from "@aztec/aztec.js/deployment"
import {
  PublicChecksArtifact,
  getStandardPublicChecks,
} from "@aztec/standard-contracts/public-checks"
import { STANDARD_PUBLIC_CHECKS_ADDRESS } from "@aztec/standard-contracts/public-checks/constants"
import type { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"

/** Address from the paylink-direct "Contract … is not deployed" failure — sanity anchor. */
const EXPECTED_PUBLIC_CHECKS_ADDRESS =
  "0x2aaa467f750cc6806cc19392045e8940d54763bf8c0cee9b8896b207ee01415a"

/** Publishes PublicChecks (class + instance) if missing and registers it on the wallet PXE. */
export async function ensurePublicChecksPublished(
  wallet: ObsidionWalletTest,
  from: AztecAddress,
): Promise<void> {
  const { instance, contractClass } = await getStandardPublicChecks()
  const canonical = STANDARD_PUBLIC_CHECKS_ADDRESS.toString()
  if (canonical !== EXPECTED_PUBLIC_CHECKS_ADDRESS) {
    throw new Error(
      `PublicChecks canonical address drift: expected ${EXPECTED_PUBLIC_CHECKS_ADDRESS}, got ${canonical}`,
    )
  }
  if (!instance.address.equals(STANDARD_PUBLIC_CHECKS_ADDRESS)) {
    throw new Error(
      `PublicChecks instance address drift: expected ${canonical}, got ${instance.address.toString()}`,
    )
  }
  console.log("[standardContracts] PublicChecks address:", canonical, "(matches expected)")
  if (
    !(await wallet.getContractClassMetadata(contractClass.id)).isContractClassPubliclyRegistered
  ) {
    await (await publishContractClass(wallet, PublicChecksArtifact)).send({ from })
  }
  if (!(await wallet.getContractMetadata(instance.address)).isContractPublished) {
    await publishInstance(wallet, instance).send({ from })
  }
  await wallet.registerContract(instance, PublicChecksArtifact)
}

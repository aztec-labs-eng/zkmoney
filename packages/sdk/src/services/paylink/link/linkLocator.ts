// A short link carries a 16-byte seed: the hash of the link's public key. Everything else it needs
// sits in a LinkLocator log on chain, found by a tag, encrypted under a key from the seed and signed
// by the link's key. Anyone holding the link can read it and announce under its tag, but only the
// key's holder can sign what it opens.

import { Contract, type ContractFunctionInteraction } from "@aztec-labs/aztec.js/contracts"
import {
  type ContractService,
  DEFAULT_CONTRACTS,
  getHardcodedArtifact,
  registerContractInPXE,
} from "@obsidion/contracts"
import type { ObsidionWallet } from "../../../obsidion/ObsidionWallet.js"
import type { LinkKind } from "./linkFragment.js"
import {
  type LinkKey,
  type LinkLocatorClasses,
  linkSecret,
  linkTag,
  locatorInstance,
  sealLinkPayload,
} from "./linkPayloads.js"

export * from "./linkFragment.js"
export * from "./linkPayloads.js"

/** Those, plus the class the deployment announces under. */
export type LinkAnnouncer = LinkLocatorClasses & Pick<ContractService, "getConfiguredClassId">

/** The bundled class alone, for a reader with no contract service, such as a browser with no account. */
export const bundledLinkLocator: LinkLocatorClasses = {
  getArtifactForClass: () => getHardcodedArtifact(DEFAULT_CONTRACTS.linkLocator),
  getKnownClassIds: async () => {
    const instance = await locatorInstance(
      await getHardcodedArtifact(DEFAULT_CONTRACTS.linkLocator),
    )
    return [instance.currentContractClassId.toString().toLowerCase()]
  },
}

/**
 * The class new links announce under: the deployment's, or the bundled one outside profile mode.
 * Undefined when the profile states no locator, and the wallet hands out full links instead.
 */
async function announceClassId(contractService: LinkAnnouncer): Promise<string | undefined> {
  let served: string | undefined
  try {
    served = contractService.getConfiguredClassId(DEFAULT_CONTRACTS.linkLocator)
  } catch {
    return undefined
  }
  return served ?? (await contractService.getKnownClassIds(DEFAULT_CONTRACTS.linkLocator))[0]
}

/** Whether this deployment announces short links. */
export async function shortLinksEnabled(contractService: LinkAnnouncer): Promise<boolean> {
  return (await announceClassId(contractService)) !== undefined
}

/** The `announce` call publishing `bytes` signed by `key`, with the locator registered in the PXE. */
export async function linkAnnounceInteraction(
  wallet: ObsidionWallet,
  contractService: LinkAnnouncer,
  kind: LinkKind,
  key: LinkKey,
  bytes: Uint8Array,
): Promise<ContractFunctionInteraction> {
  const classId = await announceClassId(contractService)
  if (!classId) throw new Error("This deployment states no link locator")
  const artifact = await contractService.getArtifactForClass(classId, DEFAULT_CONTRACTS.linkLocator)
  const instance = await locatorInstance(artifact)
  await registerContractInPXE(wallet.pxe, instance, artifact)
  return Contract.at(instance.address, artifact, wallet).methods.announce!(
    await linkTag(await linkSecret(kind, key.seed)),
    sealLinkPayload(kind, key, bytes),
  )
}

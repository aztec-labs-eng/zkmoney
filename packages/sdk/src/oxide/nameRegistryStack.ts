import {
  deployAccountMetadataRegistry,
  deployNameRegistry,
  deploySIPAFactory,
  deploySIPAResolver,
  updateAccountMetadataRegistry,
  updateResolver,
} from "@oxide/l1-contracts"

import type { Address, PublicClient, WalletClient } from "viem"

/**
 * A fresh name-resolution stack for a sandbox or a test: the `NameRegistry` and the `SIPAFactory`, the
 * `AccountMetadataRegistry` and the `SIPAResolver` module bound to `verifier`, with the registry pointed at
 * the last two.
 *
 * This is scaffolding for an empty chain, where every pointer is free to set. A deployment env is the opposite
 * case — its registry can be one a previous generation still reads — so oxide's deploy step decides those
 * pointers itself and does not come through here.
 */
export async function deployNameRegistryStack(
  walletClient: WalletClient,
  publicClient: PublicClient,
  verifier: Address,
  domainOwner: Address,
): Promise<{ nameRegistry: Address; accountMetadataRegistry: Address; sipaFactory: Address; sipaResolver: Address }> {
  const deployer = walletClient.account?.address
  if (!deployer) {
    throw new Error("walletClient has no account to deploy the NameRegistry stack from")
  }

  const nameRegistry = await deployNameRegistry(walletClient, publicClient, deployer, domainOwner)
  const sipaFactory = await deploySIPAFactory(walletClient, publicClient, deployer)
  const accountMetadataRegistry = await deployAccountMetadataRegistry(walletClient, publicClient, nameRegistry)
  const sipaResolver = await deploySIPAResolver(walletClient, publicClient, nameRegistry, sipaFactory, verifier)

  await updateAccountMetadataRegistry(walletClient, publicClient, nameRegistry, accountMetadataRegistry)
  await updateResolver(walletClient, publicClient, nameRegistry, sipaResolver)

  return { nameRegistry, accountMetadataRegistry, sipaFactory, sipaResolver }
}

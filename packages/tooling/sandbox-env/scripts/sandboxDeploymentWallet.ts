import { getInitialTestAccountsData } from "@aztec-labs/accounts/testing"
import type { Account } from "@aztec-labs/aztec.js/account"
import { createAztecNodeClient, type AztecNode } from "@aztec-labs/aztec.js/node"
import { SponsoredFPCContractArtifact } from "@aztec-labs/noir-contracts.js/SponsoredFPC"
import {
  getSponsoredFPCInstance,
  getSponsoredFeePaymentMethod,
  type ContractServiceFactory,
  type OxideTokenImmutablesSource,
} from "@obsidion/sdk"
import { ObsidionWalletTest as ObsidionWalletTestClass } from "@obsidion/sdk/test"

export interface DeploymentWalletOptions {
  dataDirectory?: string
  contractService?: ContractServiceFactory
  tokenImmutables?: OxideTokenImmutablesSource
}

export async function createAztecDeploymentWallet(
  aztecNode: string | AztecNode,
  opts: DeploymentWalletOptions = {},
): Promise<{
  node: AztecNode
  wallet: ObsidionWalletTestClass
  from: Account
  paymentMethod: Awaited<ReturnType<typeof getSponsoredFeePaymentMethod>>
}> {
  const node = typeof aztecNode === "string" ? createAztecNodeClient(aztecNode) : aztecNode
  const nodeInfo = await node.getNodeInfo()
  const wallet = await ObsidionWalletTestClass.create(
    node,
    {
      dataDirectory: opts.dataDirectory ?? `pxe-oxide-sandbox-${Date.now()}`,
      proverEnabled: nodeInfo.realProofs,
    },
    undefined,
    { contractService: opts.contractService, tokenImmutables: opts.tokenImmutables },
  )
  return prefunded(node, wallet).catch(async (error: unknown) => {
    await wallet.stop()
    throw error
  })
}

async function prefunded(node: AztecNode, wallet: ObsidionWalletTestClass) {
  const accountsData = await getInitialTestAccountsData()
  const accounts = await Promise.all(
    accountsData.map(async (accountData) => {
      const manager = await wallet.createSchnorrAccount(
        accountData.secret,
        accountData.salt,
        accountData.signingKey,
        accountData.type,
      )
      const completeAddress = await manager.getCompleteAddress()
      return manager.getAccountContract().getAccount(completeAddress)
    }),
  )
  await wallet.setAccounts(accounts)
  await wallet.pxe.registerContractClass(SponsoredFPCContractArtifact)
  await wallet.pxe.registerContract(await getSponsoredFPCInstance())
  return {
    node,
    wallet,
    from: accounts[0],
    paymentMethod: await getSponsoredFeePaymentMethod(wallet.pxe),
  }
}

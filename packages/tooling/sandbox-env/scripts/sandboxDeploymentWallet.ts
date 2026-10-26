import { getInitialTestAccountsData } from "@aztec-labs/accounts/testing"
import { createAztecNodeClient } from "@aztec-labs/aztec.js/node"
import { SponsoredFPCContractArtifact } from "@aztec-labs/noir-contracts.js/SponsoredFPC"
import { getSponsoredFPCInstance, getSponsoredFeePaymentMethod } from "@obsidion/sdk"
import { ObsidionWalletTest as ObsidionWalletTestClass } from "@obsidion/sdk/test"

/** A throwaway PXE over the sandbox's prefunded test accounts, paying through the SponsoredFPC. */
export async function createAztecDeploymentWallet(aztecNodeUrl: string): Promise<{
  node: ReturnType<typeof createAztecNodeClient>
  wallet: any
  from: any
  paymentMethod: Awaited<ReturnType<typeof getSponsoredFeePaymentMethod>>
}> {
  const node = createAztecNodeClient(aztecNodeUrl)
  const nodeInfo = await node.getNodeInfo()
  const wallet = await ObsidionWalletTestClass.create(node, {
    dataDirectory: `pxe-oxide-sandbox-${Date.now()}`,
    proverEnabled: nodeInfo.realProofs,
  })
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

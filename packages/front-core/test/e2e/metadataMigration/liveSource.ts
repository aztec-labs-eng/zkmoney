import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { Buffer32 } from "@aztec-labs/foundation/buffer"
import { LocalTeeSigner } from "@oxide/tee-enclave/signer.js"
import { SignatureBudget } from "@oxide/tee-enclave/signature_budget.js"
import { PortalLink } from "@oxide/oxide-lib/types.js"
import { BroadcasterContract, DEFAULT_CONTRACTS, getBroadcasterArtifact } from "@obsidion/sdk"
import { AZTEC_NODE_URL } from "@obsidion/core/constants"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { TokenService } from "../../../../sdk/src/services/TokenService.js"
import { waitForSandboxL1ToL2Message } from "../../../../sdk/src/utils/helper.js"
import type { ObsidionAccount } from "../../../../sdk/src/obsidion/alpha/account/ObsidionAccount.js"
import {
  l1DepositAndClaimPrivateBalance,
  linkSandboxTeeSigner,
  publishThrough,
  tryDeploySandboxTeePortalStack,
  type OxideTokenSandbox,
} from "../../../../sdk/test/utils/oxideTokenSandbox.js"

/** The rollup a source portal lives on, reached through its own test wallet. */
export type SourceChain = Pick<
  OxideTokenSandbox,
  "wallet" | "node" | "accounts" | "sponsoredFeePaymentMethod" | "rollupVersion"
> & {
  nodeUrl: string
  /** The node's admin API, which the L1-to-L2 message wait drives; unset is the sandbox default. */
  adminUrl?: string
}

export const destinationChain = (sandbox: OxideTokenSandbox): SourceChain => ({
  ...sandbox,
  nodeUrl: AZTEC_NODE_URL,
})

/**
 * A second live portal holding the user's funds, on `chain` (default: the destination rollup). `user` is the account
 * in `chain`'s wallet. The fixture never freezes it.
 */
export async function prepareLiveMetadataSource(
  sandbox: OxideTokenSandbox,
  user: ObsidionAccount,
  chain: SourceChain = destinationChain(sandbox),
) {
  const { wallet, node, sponsoredFeePaymentMethod, accounts, rollupVersion } = chain
  const { contractService } = sandbox
  // The relayer's process rebuilds the source enclave from this secret.
  const secret = Buffer32.random()
  const unlinked = new LocalTeeSigner(
    secret,
    PortalLink.from({
      l1Portal: EthAddress.ZERO,
      l2Token: AztecAddress.ZERO,
      teeRegistry: EthAddress.ZERO,
    }),
    SignatureBudget.create(),
  )
  const tokenService = await TokenService.create(wallet, user)
  const publisher = publishThrough(tokenService, accounts[0]!)
  const stack = await tryDeploySandboxTeePortalStack(node, unlinked, {
    publishL2Token: publisher.publishL2Token,
    existingTestToken: sandbox.oxideStack.l1Deployment.testToken,
    relayerPrivateKey: sandbox.oxideStack.relayerPrivateKey,
  })
  if (!stack) throw new Error("The source portal stack needs the sandbox's L1")
  const token = publisher.published()
  await waitForSandboxL1ToL2Message(wallet, accounts[0]!, stack.teeRegistration.messageKey, {
    feePaymentMethod: sponsoredFeePaymentMethod,
    adminUrl: chain.adminUrl,
  })
  const { teeSigner } = linkSandboxTeeSigner(unlinked, stack)
  tokenService.setTeeSigner(teeSigner)
  const total = 50n * 10n ** 18n
  const deposit = await l1DepositAndClaimPrivateBalance({
    oxideStack: stack,
    wallet,
    feePaymentMethod: sponsoredFeePaymentMethod,
    claimSender: accounts[0]!,
    recipient: user.getAddress(),
    amount: total,
    sharedSecretFr: Fr.random(),
    tokenContract: token,
    adminUrl: chain.adminUrl,
  })
  // The relayer releases source withdrawals from the source's own broadcaster.
  const { contract: broadcaster } = await BroadcasterContract.deploy(
    wallet,
    await getBroadcasterArtifact(),
  ).send({ from: accounts[0]!.getAddress(), fee: { paymentMethod: sponsoredFeePaymentMethod } })
  // Each service retains its own token; restore the composition root's default to the destination.
  await contractService.setContractAddress(
    DEFAULT_CONTRACTS.oxideToken,
    sandbox.tokenContract.address,
  )
  const d = stack.l1Deployment
  const tuple = {
    portal: d.tokenPortal,
    token: d.testToken,
    l2Token: token.address.toString(),
    plainWithdrawalExecutor: d.plainWithdrawalExecutor,
    l2Broadcaster: broadcaster.address.toString(),
    rollupVersion: String(rollupVersion),
  } as OxideEnvTuple
  return {
    total,
    deposit,
    stack,
    tokenContract: token,
    tokenService,
    portal: d.portal,
    tuple,
    signer: teeSigner,
    teeSigner: {
      secret: secret.toString(),
      portal: d.tokenPortal,
      l2Token: token.address.toString(),
      teeRegistry: d.teeRegistry.address.toString(),
      leafIndex: stack.teeRegistration.leafIndex,
    },
  }
}

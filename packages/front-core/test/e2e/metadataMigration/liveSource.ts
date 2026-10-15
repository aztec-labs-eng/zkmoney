import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { Buffer32 } from "@aztec-labs/foundation/buffer"
import { LocalTeeSigner } from "@oxide/tee-enclave/signer.js"
import { SignatureBudget } from "@oxide/tee-enclave/signature_budget.js"
import { BroadcasterContract, DEFAULT_CONTRACTS, getBroadcasterArtifact } from "@obsidion/sdk"
import { AZTEC_NODE_URL } from "@obsidion/core/constants"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { TokenService } from "../../../../sdk/src/services/TokenService.js"
import type { ObsidionAccount } from "../../../../sdk/src/obsidion/alpha/account/ObsidionAccount.js"
import { deployHarnessTeePortalStack } from "../../../../sdk/test/migration/oxideStackHarness.js"
import {
  initializePortalAndRegisterTeeForOxideToken,
  l1DepositAndClaimPrivateBalance,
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
  const secret = Buffer32.random()
  let teeSigner = new LocalTeeSigner(
    secret,
    {
      l1Portal: EthAddress.ZERO,
      l1ChainId: 31337n,
      l2Portal: AztecAddress.ZERO,
      rollupVersion,
    },
    SignatureBudget.create(),
  )
  const stack = await deployHarnessTeePortalStack(
    node,
    teeSigner,
    sandbox.oxideStack.relayerPrivateKey,
    sandbox.oxideStack.l1Deployment.testToken,
  )
  const tokenService = await TokenService.create(wallet, user, undefined, teeSigner)
  const token = await tokenService.deployToken(
    EthAddress.fromString(stack.l1Deployment.tokenPortal),
    "Source DAI",
    "DAI",
    18,
    { deployerAccount: accounts[0]! },
  )
  teeSigner = teeSigner.withPortalContext({
    l1Portal: EthAddress.fromString(stack.l1Deployment.tokenPortal),
    l1ChainId: 31337n,
    l2Portal: token.address,
    rollupVersion,
  })
  tokenService.setTeeSigner(teeSigner)
  await initializePortalAndRegisterTeeForOxideToken({
    teeSigner,
    oxideStack: stack,
    l2BridgeAddress: token.address,
    wallet,
    relayerAccount: accounts[0]!,
    feePaymentMethod: sponsoredFeePaymentMethod,
    bridgeArtifact: await contractService.getArtifactForContract(DEFAULT_CONTRACTS.oxideToken),
  })
  const total = 50n * 10n ** 18n
  const deposit = await l1DepositAndClaimPrivateBalance({
    oxideStack: stack,
    wallet,
    feePaymentMethod: sponsoredFeePaymentMethod,
    claimSender: accounts[0]!,
    recipient: user.getAddress(),
    amount: total,
    sharedSecretFr: Fr.random(),
    l1ChainId: 31337n,
    teeSigner,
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
      rollupVersion,
    },
  }
}

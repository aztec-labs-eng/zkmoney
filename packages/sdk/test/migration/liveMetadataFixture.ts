import { AztecAddress, EthAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { Buffer32 } from "@aztec/foundation/buffer"
import { createExtendedL1Client } from "@aztec/ethereum/client"
import { deployL1Contract } from "@aztec/ethereum/deploy-l1-contract"
import { LocalTeeSigner } from "@oxide/tee-enclave/signer.js"
import { SignatureBudget } from "@oxide/tee-enclave/signature_budget.js"
import {
  deployWithdrawalSubsidyManager,
  MockV3AggregatorAbi,
  MockV3AggregatorBytecode,
} from "@oxide/l1-contracts"
import { foundry } from "viem/chains"
import { DEFAULT_CONTRACTS } from "@obsidion/core/constants"
import { TokenService } from "../../src/services/TokenService.js"
import type { ObsidionAccount } from "../../src/obsidion/alpha/account/ObsidionAccount.js"
import { deployHarnessTeePortalStack } from "./oxideStackHarness.js"
import {
  initializePortalAndRegisterTeeForOxideToken,
  l1DepositAndClaimPrivateBalance,
  OXIDE_SANDBOX_RELAYER_PRIVATE_KEY,
  type OxideTokenSandbox,
} from "../utils/oxideTokenSandbox.js"

/** A second LIVE portal on the destination rollup. It is never frozen by this fixture. */
export async function prepareLiveMetadataSource(sandbox: OxideTokenSandbox, user: ObsidionAccount) {
  const { wallet, node, contractService, sponsoredFeePaymentMethod, accounts } = sandbox
  const secret = Buffer32.random()
  let teeSigner = new LocalTeeSigner(
    secret,
    {
      l1Portal: EthAddress.ZERO,
      l1ChainId: 31337n,
      l2Portal: AztecAddress.ZERO,
      rollupVersion: sandbox.rollupVersion,
    },
    SignatureBudget.create(),
  )
  const stack = await deployHarnessTeePortalStack(
    node,
    teeSigner,
    OXIDE_SANDBOX_RELAYER_PRIVATE_KEY,
    sandbox.oxideStack.l1Deployment.testToken,
  )
  const service = await TokenService.create(wallet, user, undefined, teeSigner)
  const token = await service.deployToken(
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
    rollupVersion: sandbox.rollupVersion,
  })
  service.setTeeSigner(teeSigner)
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
  await l1DepositAndClaimPrivateBalance({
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
  })
  const client = createExtendedL1Client(
    ["http://localhost:8545"],
    OXIDE_SANDBOX_RELAYER_PRIVATE_KEY,
    foundry,
  )
  const feed = (
    await deployL1Contract(client, MockV3AggregatorAbi, MockV3AggregatorBytecode, [
      8,
      3000n * 10n ** 8n,
    ])
  ).address
  const manager = await deployWithdrawalSubsidyManager(
    client,
    EthAddress.fromString(stack.relayerWallet.account!.address),
    EthAddress.fromString(stack.l1Deployment.tokenPortal),
    feed,
  )
  // Each service retains its own token; restore the composition root's default to the destination.
  await contractService.setContractAddress(
    DEFAULT_CONTRACTS.oxideToken,
    sandbox.tokenContract.address,
  )
  return {
    total,
    tokenService: service,
    portal: stack.l1Deployment.portal,
    worker: {
      portal: stack.l1Deployment.tokenPortal,
      pool: stack.l1Deployment.pool,
      l2Token: token.address.toString(),
      subsidyManager: manager.toString(),
      teeSecret: secret.toString(),
    },
  }
}

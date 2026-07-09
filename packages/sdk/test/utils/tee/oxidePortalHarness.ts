import { AztecAddress } from "@aztec/aztec.js/addresses"
import { createExtendedL1Client } from "@aztec/ethereum/client"
import { EthAddress } from "@aztec/foundation/eth-address"
import type { Buffer32 } from "@aztec/foundation/buffer"
import {
  deployFrozenDepositRefundVerifier,
  deployFrozenNotesRefundVerifier,
  deployNitroValidator,
  deployOxidePortal,
  deployPool,
  deployUnprocessedDepositRefundVerifier,
  OxidePortalAbi,
  OxideTestERC20Abi,
  OxideTestERC20Bytecode,
  PoolContract,
  type OxidePortalContract,
} from "@oxide/l1-contracts"
import type { P256PublicKey } from "@oxide/oxide-lib/encryption.js"
import { getContract, type Address, type Chain, type Hex, type PublicClient, type WalletClient } from "viem"

import {
  generateTestAttestation,
  type TestAttestationFixture,
} from "./gen_test_attestation.js"
import { deployTestCertManager } from "./deploy_test_cert_manager.js"

const ONE_ETH = 10n ** 18n
const CAPS_RATE = ONE_ETH
const CAPS_GLOBAL_LIMIT = 500_000n * ONE_ETH

export interface AztecL1Wiring {
  registry: Address
  rollup: Address
  inbox: Address
  outbox: Address
  rollupVersion: bigint
}

export interface TEEDraftKeys {
  pubKeyX: Buffer32
  pubKeyY: Buffer32
  ethAddress: EthAddress
  encryptionPublicKey: P256PublicKey
}

export interface DeploymentResultWithNitro {
  tokenPortal: Address
  testToken: Address
  registryAddress: Address
  pool: Address
  portal: OxidePortalContract
  nitroValidatorAddress: Address
  certManagerAddress: Address
  frozenNotesRefundVerifierAddress: Address
  frozenDepositRefundVerifierAddress: Address
  unprocessedDepositRefundVerifierAddress: Address
  fixture: TestAttestationFixture
}

export async function deploySandboxOxidePortalStack(
  walletClient: WalletClient,
  publicClient: PublicClient,
  aztec: AztecL1Wiring,
  teeKeys: TEEDraftKeys,
  options: {
    relayerPrivateKey: Hex
    l1Chain: Chain
    l1RpcUrl: string
    l1ChainTimestampMillis?: number
    // Bind the portal to an already-deployed underlying ERC20 (cross-generation
    // reclaim tests) instead of deploying a fresh one.
    existingTestToken?: Address
  },
): Promise<DeploymentResultWithNitro> {
  const account = walletClient.account!
  const owner = EthAddress.fromString(account.address)

  let testToken: Address
  if (options.existingTestToken) {
    testToken = options.existingTestToken
  } else {
    const tokenHash = await walletClient.deployContract({
      account,
      chain: walletClient.chain!,
      abi: OxideTestERC20Abi,
      bytecode: OxideTestERC20Bytecode,
      args: ["USD Coin", "USDC", account.address],
    })
    const tokenReceipt = await publicClient.waitForTransactionReceipt({ hash: tokenHash })
    testToken = tokenReceipt.contractAddress!
  }

  const fixture = generateTestAttestation({
    pubKeyX: teeKeys.pubKeyX,
    pubKeyY: teeKeys.pubKeyY,
    encPubKeyX: teeKeys.encryptionPublicKey.x,
    encPubKeyY: teeKeys.encryptionPublicKey.y,
    timestampMillis: options.l1ChainTimestampMillis,
  })

  const extendedClient = createExtendedL1Client(
    [options.l1RpcUrl],
    options.relayerPrivateKey,
    options.l1Chain,
  )

  const certManagerEth = await deployTestCertManager(extendedClient, fixture.rootArgs)
  const nitroValidatorEth = await deployNitroValidator(extendedClient, certManagerEth)
  const poolEth = await deployPool(extendedClient, EthAddress.fromString(aztec.rollup), owner)
  const frozenNotesVerifierEth = await deployFrozenNotesRefundVerifier(extendedClient)
  const frozenDepositVerifierEth = await deployFrozenDepositRefundVerifier(extendedClient)
  const unprocessedDepositVerifierEth = await deployUnprocessedDepositRefundVerifier(extendedClient)

  const portal = await deployOxidePortal(extendedClient, {
    owner,
    pool: poolEth,
    certManager: certManagerEth,
    nitroValidator: nitroValidatorEth,
    underlying: EthAddress.fromString(testToken),
    aztec: {
      inbox: EthAddress.fromString(aztec.inbox),
      outbox: EthAddress.fromString(aztec.outbox),
      rollup: EthAddress.fromString(aztec.rollup),
      registry: EthAddress.fromString(aztec.registry),
      frozenNotesRefundVerifier: frozenNotesVerifierEth,
      frozenDepositRefundVerifier: frozenDepositVerifierEth,
      unprocessedDepositRefundVerifier: unprocessedDepositVerifierEth,
      rollupVersion: aztec.rollupVersion,
    },
    rate: CAPS_RATE,
    globalLimit: CAPS_GLOBAL_LIMIT,
  })

  await new PoolContract(extendedClient, poolEth).registerPortal(portal.address, {
    waitForReceipt: true,
  })

  return {
    tokenPortal: portal.address.toString() as Address,
    testToken,
    registryAddress: aztec.registry,
    pool: poolEth.toString() as Address,
    portal,
    nitroValidatorAddress: nitroValidatorEth.toString() as Address,
    certManagerAddress: certManagerEth.toString() as Address,
    frozenNotesRefundVerifierAddress: frozenNotesVerifierEth.toString() as Address,
    frozenDepositRefundVerifierAddress: frozenDepositVerifierEth.toString() as Address,
    unprocessedDepositRefundVerifierAddress: unprocessedDepositVerifierEth.toString() as Address,
    fixture,
  }
}

export async function initializePortal(
  walletClient: WalletClient,
  publicClient: PublicClient,
  portalAddress: Address,
  l2BridgeAddress: AztecAddress,
): Promise<void> {
  const portal = getContract({
    address: portalAddress,
    abi: OxidePortalAbi,
    client: { public: publicClient, wallet: walletClient },
  })
  const hash = await portal.write.initialize([l2BridgeAddress.toString()], {
    account: walletClient.account!,
    chain: walletClient.chain!,
  })
  await publicClient.waitForTransactionReceipt({ hash })
}

export async function mintTestTokens(
  walletClient: WalletClient,
  publicClient: PublicClient,
  tokenAddress: Address,
  recipient: Address,
  amount: bigint,
): Promise<void> {
  const token = getContract({
    address: tokenAddress,
    abi: OxideTestERC20Abi,
    client: { public: publicClient, wallet: walletClient },
  })
  const hash = await token.write.mint([recipient, amount], {
    account: walletClient.account!,
    chain: walletClient.chain!,
  })
  await publicClient.waitForTransactionReceipt({ hash })
}

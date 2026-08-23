import { AztecAddress } from "@aztec/aztec.js/addresses"
import { createExtendedL1Client } from "@aztec/ethereum/client"
import { EthAddress } from "@aztec/foundation/eth-address"
import type { Buffer32 } from "@aztec/foundation/buffer"
import {
  deployAccountRegistryAndSIPAFactory,
  deployFrozenDepositRefundVerifier,
  deployFrozenNotesRefundVerifier,
  deployNitroValidator,
  deployOxidePortal,
  deployPool,
  deployUnprocessedDepositRefundVerifier,
  OxidePortalAbi,
  TestERC20Abi,
  TestERC20Bytecode,
  PoolContract,
  type OxidePortalContract,
} from "@oxide/l1-contracts"
import type { P256PublicKey } from "@oxide/oxide-lib/encryption.js"
import {
  getContract,
  type Address,
  type Chain,
  type Hex,
  type PublicClient,
  type WalletClient,
} from "viem"

import { generateTestAttestation, type TestAttestationFixture } from "./gen_test_attestation.js"
import { deployTestCertManager } from "./deploy_test_cert_manager.js"

const ONE_ETH = 10n ** 18n
const CAPS_RATE = ONE_ETH
const CAPS_GLOBAL_LIMIT = 500_000n * ONE_ETH

export interface AztecL1Wiring {
  registry: EthAddress
  rollup: EthAddress
  inbox: EthAddress
  outbox: EthAddress
  rollupVersion: bigint
}

function requireEthAddress(value: unknown, name: string): EthAddress {
  if (value == null || value === "") {
    throw new Error(
      `Aztec L1 wiring missing ${name} — is \`aztec start --local-network\` fully up? ` +
        `node_getNodeInfo must return l1ContractAddresses.${name}.`,
    )
  }
  if (value instanceof EthAddress) {
    return value
  }
  return EthAddress.fromString(String(value))
}

export function aztecL1WiringFromNodeInfo(nodeInfo: {
  rollupVersion: number
  l1ContractAddresses: {
    registryAddress?: unknown
    rollupAddress?: unknown
    inboxAddress?: unknown
    outboxAddress?: unknown
  }
}): AztecL1Wiring {
  const l1 = nodeInfo.l1ContractAddresses
  return {
    registry: requireEthAddress(l1.registryAddress, "registryAddress"),
    rollup: requireEthAddress(l1.rollupAddress, "rollupAddress"),
    inbox: requireEthAddress(l1.inboxAddress, "inboxAddress"),
    outbox: requireEthAddress(l1.outboxAddress, "outboxAddress"),
    rollupVersion: BigInt(nodeInfo.rollupVersion),
  }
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
  /**
   * The oxide AccountRegistry the Pool binds as the sole issuer of SIPAs it admits deposits from —
   * NOT `registryAddress`, which is the Aztec rollup registry. Any test that deploys a SIPA must
   * use this one, or the Pool rejects its deposit with `Pool__CallerNotSIPA`.
   */
  accountRegistry: Address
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
      abi: TestERC20Abi,
      bytecode: TestERC20Bytecode,
      args: ["BOLD", "BOLD", account.address],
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
  // The Pool binds an AccountRegistry immutably — sole issuer of the SIPAs it admits deposits
  // from — and reads `sipaImplementation()` off it in its constructor, so a real registry has to
  // exist first. Nothing here resolves a name or REGISTERS one, so the verifier / factory /
  // beneficiary / fee-token slots all take the owner address (the constructor only rejects a zero
  // factory or fee token) and the min/fee are zero; the registry mints its own SIPA implementation.
  const { accountRegistry } = await deployAccountRegistryAndSIPAFactory(
    walletClient,
    publicClient,
    account.address,
    account.address,
    account.address,
    account.address,
    account.address,
    0n,
    0n,
  )
  const poolEth = await deployPool(
    extendedClient,
    aztec.rollup,
    owner,
    EthAddress.fromString(accountRegistry),
  )
  const frozenNotesVerifierEth = await deployFrozenNotesRefundVerifier(extendedClient)
  const frozenDepositVerifierEth = await deployFrozenDepositRefundVerifier(extendedClient)
  const unprocessedDepositVerifierEth = await deployUnprocessedDepositRefundVerifier(extendedClient)

  const portal = await deployOxidePortal(extendedClient, {
    owner,
    pool: poolEth,
    // The portal skims a cut of deposits/withdrawals to an L1 FPCFunder that tops up the ClaimFPC.
    // A zero cut keeps deposited amounts whole, which is what the balance assertions here expect,
    // and leaves the funder inert -- the payout is guarded on `cut > 0`.
    fpcFunder: EthAddress.ZERO,
    fpcFundingCut: 0n,
    certManager: certManagerEth,
    nitroValidator: nitroValidatorEth,
    underlying: EthAddress.fromString(testToken),
    registry: aztec.registry,
    rollupVersion: aztec.rollupVersion,
    verifiers: {
      frozenNotes: frozenNotesVerifierEth,
      frozenDeposit: frozenDepositVerifierEth,
      unprocessedDeposit: unprocessedDepositVerifierEth,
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
    registryAddress: aztec.registry.toString() as Address,
    accountRegistry,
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
    abi: TestERC20Abi,
    client: { public: publicClient, wallet: walletClient },
  })
  const hash = await token.write.mint([recipient, amount], {
    account: walletClient.account!,
    chain: walletClient.chain!,
  })
  await publicClient.waitForTransactionReceipt({ hash })
}

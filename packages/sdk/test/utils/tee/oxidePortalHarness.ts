import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { createExtendedL1Client } from "@aztec-labs/ethereum/client"
import { deployL1Contract } from "@aztec-labs/ethereum/deploy-l1-contract"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import type { Buffer32 } from "@aztec-labs/foundation/buffer"
import type { SipaGeneration } from "@obsidion/core/types"
import {
  addForwardingTableRow,
  deployAddPasskeySIPAFactory,
  deployNameRegistryStack,
  deployPlainWithdrawalExecutor,
  deployStablecoinWithdrawalExecutor,
  ADD_PASSKEY_SWEEP_FEE,
  DEPOSIT_SWEEP_FEE,
  REGISTRATION_SWEEP_FEE,
  deployForwardingTable,
  deployRegistrationController,
  readSIPAImplementations,
} from "@obsidion/l1-contracts/deploy/index.js"
import { updateRegistrationController } from "@obsidion/l1-contracts/name_registry.js"
import { setRegistrationFactory } from "@obsidion/l1-contracts/registration_controller.js"
import { readSIPAImplementation } from "@obsidion/l1-contracts/sipa_factory.js"
import {
  deployFrozenDepositsRefundVerifier,
  deployFrozenNotesRefundVerifier,
  deployNitroValidator,
  deployPortalFactory,
  deployTeeRegistry,
  deployUnprocessedDepositRefundVerifier,
} from "@oxide/l1-contracts/deploy/index.js"
import {
  MockV3AggregatorAbi,
  MockV3AggregatorBytecode,
  OxideAccountFactoryAbi,
  OxideAccountFactoryBytecode,
  MintableTokenAbi,
  MintableTokenBytecode,
} from "@obsidion/l1-contracts/artifacts.js"
import type { OxidePortalContract } from "@oxide/l1-contracts/oxide_portal.js"
import type { PortalFactoryContract } from "@oxide/l1-contracts/portal_factory.js"
import type { TeeRegistryContract } from "@oxide/l1-contracts/tee_registry.js"
import { hashPcr0 } from "@oxide/oxide-lib/attestation/pcr0.js"
import type { P256PublicKey } from "@oxide/oxide-lib/encryption.js"
import type { OxideTokenImmutables } from "@oxide/oxide-lib/token_immutables.js"
import {
  erc20Abi,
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
export const HARNESS_TX_AMOUNT_CAP = 5166n * ONE_ETH
export const HARNESS_DEPOSIT_FEE = DEPOSIT_SWEEP_FEE
export const HARNESS_REGISTRATION_FEE = REGISTRATION_SWEEP_FEE
export const HARNESS_WITHDRAWAL_FEE = ONE_ETH / 10n
export const HARNESS_FEE_BENEFICIARY = `0x${"fee".padStart(40, "0")}` as Address
export const HARNESS_STABLECOIN_SUBSIDY = `0x${"5b".repeat(20)}` as Address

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

export type RegistrationDeployOpts = {
  domainOwner: Address
  feeBeneficiary: Address
  registrationMin: bigint
  registrationFee: bigint
}

export type PortalCapsOpts = {
  rate: bigint
  globalLimit: bigint
  txAmountCap?: bigint
}

export type PublishL2Token = (immutables: OxideTokenImmutables) => Promise<AztecAddress>

export interface DeploymentResultWithNitro {
  tokenPortal: Address
  testToken: Address
  registryAddress: Address
  nameRegistry: Address
  accountMetadataRegistry: Address
  depositSIPAFactory: Address
  registrationSIPAFactory: Address
  addPasskeySIPAFactory: Address
  generation: SipaGeneration
  sipaResolver: Address
  accountFactory?: Address
  namePortal: Address
  plainWithdrawalExecutor: Address
  stablecoinWithdrawalExecutor: Address
  registrationController?: Address
  forwardingTable: Address
  depositSIPAImplementation: Address
  registrationSIPAImplementation: Address
  addPasskeySIPAImplementation: Address
  portal: OxidePortalContract
  l2Token: AztecAddress
  immutables: OxideTokenImmutables
  teeRegistry: TeeRegistryContract
  portalFactory: PortalFactoryContract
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
    existingTestToken?: Address
    registration?: RegistrationDeployOpts
    caps?: PortalCapsOpts
    tokenName?: string
    tokenSymbol?: string
    publishL2Token: PublishL2Token
  },
): Promise<DeploymentResultWithNitro> {
  const account = walletClient.account!

  let testToken: Address
  if (options.existingTestToken) {
    testToken = options.existingTestToken
  } else {
    const tokenHash = await walletClient.deployContract({
      account,
      chain: walletClient.chain!,
      abi: MintableTokenAbi,
      bytecode: MintableTokenBytecode,
      args: [options.tokenName ?? "DAI", options.tokenSymbol ?? "DAI", 18],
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

  const owner = EthAddress.fromString(extendedClient.account.address)
  const certManagerEth = await deployTestCertManager(extendedClient, fixture.rootArgs)
  const nitroValidatorEth = await deployNitroValidator(extendedClient, certManagerEth)
  const teeRegistry = await deployTeeRegistry(extendedClient, {
    pcr0Hash: hashPcr0(fixture.summary.pcr0),
    certManager: certManagerEth,
    nitroValidator: nitroValidatorEth,
    registry: aztec.registry,
    rollupVersion: aztec.rollupVersion,
  })
  let accountFactory: Address | undefined
  if (options.registration) {
    accountFactory = String(
      (
        await deployL1Contract(
          extendedClient,
          OxideAccountFactoryAbi,
          OxideAccountFactoryBytecode,
          [],
        )
      ).address,
    ) as Address
  }
  const reg = options.registration
  const forwardingTable = await deployForwardingTable(walletClient, publicClient, {
    owner: account.address,
    rollupVersion: aztec.rollupVersion,
    beneficiary: reg?.feeBeneficiary ?? account.address,
    rows: [],
  })
  const {
    nameRegistry,
    namePortal,
    accountMetadataRegistry,
    depositSIPAFactory,
    registrationSIPAFactory,
    sipaResolver,
  } = await deployNameRegistryStack(walletClient, publicClient, {
    verifier: account.address,
    domainOwner: reg?.domainOwner ?? account.address,
    forwardingTable,
    accountFactory: accountFactory ?? account.address,
    aztecRegistry: aztec.registry.toString() as Address,
  })
  const addPasskeySIPAFactory = await deployAddPasskeySIPAFactory(walletClient, publicClient, {
    accountFactory: accountFactory ?? account.address,
    nameRegistry,
    namePortal,
    forwardingTable,
  })
  let registrationController: Address | undefined
  if (reg) {
    registrationController = await deployRegistrationController(
      walletClient,
      publicClient,
      nameRegistry,
      testToken,
      reg.registrationMin,
      reg.registrationFee,
    )
    await setRegistrationFactory(
      walletClient,
      publicClient,
      registrationController,
      registrationSIPAFactory,
      true,
    )
    await updateRegistrationController(
      walletClient,
      publicClient,
      nameRegistry,
      registrationController,
    )
  }
  const frozenNotesVerifierEth = await deployFrozenNotesRefundVerifier(extendedClient)
  const frozenDepositVerifierEth = await deployFrozenDepositsRefundVerifier(extendedClient)
  const unprocessedDepositVerifierEth = await deployUnprocessedDepositRefundVerifier(extendedClient)

  const portalFactory = await deployPortalFactory(extendedClient, {
    owner,
    teeRegistry: teeRegistry.address,
    registry: aztec.registry,
    rollupVersion: aztec.rollupVersion,
    verifiers: {
      frozenNotes: frozenNotesVerifierEth,
      frozenDeposits: frozenDepositVerifierEth,
      unprocessedDeposit: unprocessedDepositVerifierEth,
    },
  })
  const portalArgs = {
    underlying: EthAddress.fromString(testToken),
    txAmountCap: options.caps?.txAmountCap ?? HARNESS_TX_AMOUNT_CAP,
    rate: options.caps?.rate ?? CAPS_RATE,
    globalLimit: options.caps?.globalLimit ?? CAPS_GLOBAL_LIMIT,
  }
  const underlying = { address: testToken, abi: erc20Abi } as const
  const [name, symbol, decimals] = await Promise.all([
    publicClient.readContract({ ...underlying, functionName: "name" }),
    publicClient.readContract({ ...underlying, functionName: "symbol" }),
    publicClient.readContract({ ...underlying, functionName: "decimals" }),
  ])
  const immutables: OxideTokenImmutables = {
    portal: await portalFactory.predictPortalAddress(portalArgs),
    teeRegistry: teeRegistry.address,
    name,
    symbol,
    decimals,
    maxNoteAmount: portalArgs.txAmountCap,
  }
  const l2Token = await options.publishL2Token(immutables)
  const { portal } = await portalFactory.deployPortal(portalArgs, l2Token, {
    waitForReceipt: true,
  })

  await addForwardingTableRow(walletClient, publicClient, forwardingTable, {
    token: testToken,
    portal: portal.address.toString() as Address,
    factories: [
      { sipaFactory: depositSIPAFactory, beneficiaryFee: 0n, sweepTip: HARNESS_DEPOSIT_FEE },
      {
        sipaFactory: registrationSIPAFactory,
        beneficiaryFee: 0n,
        sweepTip: HARNESS_REGISTRATION_FEE,
      },
      { sipaFactory: addPasskeySIPAFactory, beneficiaryFee: 0n, sweepTip: ADD_PASSKEY_SWEEP_FEE },
    ],
  })
  const [
    { depositSIPAImplementation, registrationSIPAImplementation },
    addPasskeySIPAImplementation,
  ] = await Promise.all([
    readSIPAImplementations(publicClient, { depositSIPAFactory, registrationSIPAFactory }),
    readSIPAImplementation(publicClient, addPasskeySIPAFactory),
  ])
  const { address: priceFeed } = await deployL1Contract(
    extendedClient,
    MockV3AggregatorAbi,
    MockV3AggregatorBytecode,
    [8, 3000_00000000n],
  )
  const { executor: plainWithdrawalExecutor } = await deployPlainWithdrawalExecutor(
    extendedClient,
    portal.address,
    HARNESS_WITHDRAWAL_FEE,
    EthAddress.fromString(HARNESS_FEE_BENEFICIARY),
    owner,
    priceFeed,
  )
  const stablecoinWithdrawalExecutor = await deployStablecoinWithdrawalExecutor(
    extendedClient,
    portal.address,
    HARNESS_WITHDRAWAL_FEE,
    EthAddress.fromString(HARNESS_FEE_BENEFICIARY),
    priceFeed,
  )

  return {
    tokenPortal: portal.address.toString() as Address,
    testToken,
    registryAddress: aztec.registry.toString() as Address,
    nameRegistry,
    accountMetadataRegistry,
    depositSIPAFactory,
    registrationSIPAFactory,
    addPasskeySIPAFactory,
    generation: {
      depositSIPAFactory,
      registrationSIPAFactory,
      addPasskeySIPAFactory,
      forwardingTable,
      depositSIPAImplementation,
      registrationSIPAImplementation,
      addPasskeySIPAImplementation,
    },
    sipaResolver,
    accountFactory,
    namePortal,
    registrationController,
    plainWithdrawalExecutor: plainWithdrawalExecutor.toString() as Address,
    stablecoinWithdrawalExecutor: stablecoinWithdrawalExecutor.toString() as Address,
    forwardingTable,
    depositSIPAImplementation,
    registrationSIPAImplementation,
    addPasskeySIPAImplementation,
    portal,
    l2Token,
    immutables,
    teeRegistry,
    portalFactory,
    nitroValidatorAddress: nitroValidatorEth.toString() as Address,
    certManagerAddress: certManagerEth.toString() as Address,
    frozenNotesRefundVerifierAddress: frozenNotesVerifierEth.toString() as Address,
    frozenDepositRefundVerifierAddress: frozenDepositVerifierEth.toString() as Address,
    unprocessedDepositRefundVerifierAddress: unprocessedDepositVerifierEth.toString() as Address,
    fixture,
  }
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
    abi: MintableTokenAbi,
    client: { public: publicClient, wallet: walletClient },
  })
  const hash = await token.write.mint([recipient, amount], {
    account: walletClient.account!,
    chain: walletClient.chain!,
  })
  await publicClient.waitForTransactionReceipt({ hash })
}

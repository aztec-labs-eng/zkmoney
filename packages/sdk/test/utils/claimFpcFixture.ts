/**
 * ClaimFPC test fixture: a synthetic oxide identity (domain owner + bootstrap key, CREATE2 account
 * prediction, EIP-712 NameClaim + L2 binding signatures — byte-identical to the L1 Registry /
 * OxideAccountFactory shapes) plus deploy-and-fund of the FPC itself.
 */

import { AztecAddress } from "@aztec/aztec.js/addresses"
import { ContractArtifact } from "@aztec/aztec.js/abi"
import { Fr } from "@aztec/aztec.js/fields"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { L1FeeJuicePortalManager } from "@aztec/aztec.js/ethereum"
import { createExtendedL1Client } from "@aztec/ethereum/client"
import { createEthereumChain } from "@aztec/ethereum/chain"
import { FeeJuiceContract } from "@aztec/noir-contracts.js/FeeJuice"
import { loadContractArtifact } from "@aztec/stdlib/abi"
import { NoirCompiledContract } from "@aztec/stdlib/noir"
import { computeSaltedInitializationHash, type ContractInstance } from "@aztec/stdlib/contract"
import { createLogger } from "@aztec/foundation/log"
import { BaseAccount } from "@aztec/aztec.js/account"
import {
  concatHex,
  domainSeparator,
  encodeAbiParameters,
  keccak256,
  toBytes,
  toHex,
  type Hex,
} from "viem"
import { mnemonicToAccount, privateKeyToAccount } from "viem/accounts"
import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest"
import { ClaimFPCContract } from "@obsidion/contracts"
import { waitForSandboxL1ToL2Message } from "../../src/utils/helper.js"
import { claimFpcPasswordHash } from "../../src/feePaymentMethod/claimFpcRefuel.js"
import { L1_CHAIN_ID } from "../../src/utils/constants.js"
import {
  ANVIL_TEST_MNEMONIC,
  CLAIM_FPC_MAX_BATCH_DA_GAS,
  CLAIM_FPC_MAX_BATCH_L2_GAS,
  L1_RPC_URL as CORE_L1_RPC_URL,
} from "@obsidion/core/constants"
import {
  KIND_OPEN_BATCH,
  type ClaimFpcConfig,
  type ClaimFpcPolicy,
  type ClaimFpcWhitelistEntry,
  type ClassWitnessInput,
  type NameClaimWitness,
  bytes32ToFieldPair,
  buildClaimFpcPolicy,
} from "../../src/feePaymentMethod/claimSponsoredCall.js"

const FEE_JUICE_AMOUNT = 1000000000000000000000n // 1e21

/** Configure-password for test instances; not a secret. */
export const TEST_CLAIM_FPC_PASSWORD = "test-claim-fpc-password"

// Synthetic L1 constants — the FPC only checks signature/derivation consistency against its
// config, so the Registry/factory need not exist on the test chain.
const REGISTRY_ADDRESS = "0x00000000000000000000000000000000000eeee1" as Hex
const FACTORY_ADDRESS = "0x00000000000000000000000000000000000eeee2" as Hex
const IMPLEMENTATION_ADDRESS = "0x00000000000000000000000000000000000eeee3" as Hex
const L1_CHAIN = 31337

const DOMAIN_OWNER_PK = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as Hex

/** Default test fee-per-gas (both dimensions) — see `makeTestClaimFpcConfig`. */
export const TEST_MAX_FEE_PER_GAS = 10n ** 15n

/**
 * The production-shaped policy entry: one OPEN_BATCH leaf whose per-batch budget is the shared
 * cap constants at `maxFeePerGas` — any private, non-FPC call dispatches under it.
 */
export function openBatchEntry(maxFeePerGas: bigint = TEST_MAX_FEE_PER_GAS): ClaimFpcWhitelistEntry {
  return {
    kind: KIND_OPEN_BATCH,
    target: Fr.ZERO,
    selector: Fr.ZERO,
    max_fee:
      BigInt(CLAIM_FPC_MAX_BATCH_DA_GAS) * maxFeePerGas +
      BigInt(CLAIM_FPC_MAX_BATCH_L2_GAS) * maxFeePerGas,
  }
}

/** BY_CLASS whitelist witness for a (deployed or counterfactual) contract instance. */
export async function classWitnessFor(instance: ContractInstance): Promise<ClassWitnessInput> {
  return {
    classId: instance.originalContractClassId,
    saltedInitializationHash: await computeSaltedInitializationHash(instance),
    publicKeys: instance.publicKeys.toNoirStruct(),
  }
}

export interface SyntheticOxideIdentity {
  bootstrapPk: Hex
  bootstrapAddress: Hex
  oxideAccount: Hex
  pubkeys: {
    domainOwnerPubKeyX: Uint8Array
    domainOwnerPubKeyY: Uint8Array
    bootstrapPubKeyX: Uint8Array
    bootstrapPubKeyY: Uint8Array
  }
}

function pubkeyXY(account: { publicKey: Hex }): [Uint8Array, Uint8Array] {
  const pub = toBytes(account.publicKey) // 0x04 || x || y
  return [pub.slice(1, 33), pub.slice(33, 65)]
}

export function registryDomainSeparator(): Uint8Array {
  return toBytes(
    domainSeparator({
      domain: {
        name: "Oxide AccountRegistry",
        version: "1",
        chainId: L1_CHAIN,
        verifyingContract: REGISTRY_ADDRESS,
      },
    }),
  )
}

/** OxideAccountFactory.predictAccountAddress: OZ ERC-1167 clone with immutable args, salt 0. */
export function predictOxideAccount(bootstrap: Hex): Hex {
  const initCode = concatHex([
    "0x61004d3d81600a3d39f3363d3d373d3d3d363d73",
    IMPLEMENTATION_ADDRESS,
    "0x5af43d82803e903d91602b57fd5bf3",
    encodeAbiParameters([{ type: "address" }], [bootstrap]),
  ])
  const digest = keccak256(
    concatHex(["0xff", FACTORY_ADDRESS, toHex(0n, { size: 32 }), keccak256(initCode)]),
  )
  return `0x${digest.slice(26)}` as Hex
}

function sigToRS(sig: Hex): Uint8Array {
  return toBytes(sig).slice(0, 64)
}

/**
 * Mint a full eligibility witness: fresh bootstrap key, its CREATE2-derived oxide account, the
 * domain owner's NameClaim signature over it, and the bootstrap key's binding signature over the
 * given L2 address.
 */
export async function makeNameClaimWitness(
  user: AztecAddress,
  nameHash: Uint8Array,
  bootstrapPk: Hex,
): Promise<{ witness: NameClaimWitness; identity: SyntheticOxideIdentity }> {
  const domainOwner = privateKeyToAccount(DOMAIN_OWNER_PK)
  const bootstrap = privateKeyToAccount(bootstrapPk)
  const oxideAccount = predictOxideAccount(bootstrap.address)

  const nonce = Fr.random().toBuffer()
  const deadlineValue = BigInt(Math.floor(Date.now() / 1000) + 3600)
  const deadline = toBytes(toHex(deadlineValue, { size: 32 }))

  const claimSig = await domainOwner.signTypedData({
    domain: {
      name: "Oxide AccountRegistry",
      version: "1",
      chainId: L1_CHAIN,
      verifyingContract: REGISTRY_ADDRESS,
    },
    types: {
      NameClaim: [
        { name: "nameHash", type: "bytes32" },
        { name: "userAddress", type: "address" },
        { name: "nonce", type: "uint256" },
        { name: "deadline", type: "uint256" },
      ],
    },
    primaryType: "NameClaim",
    message: {
      nameHash: toHex(nameHash),
      userAddress: oxideAccount,
      nonce: BigInt(toHex(nonce)),
      deadline: deadlineValue,
    },
  })

  // binding: keccak("OBSIDION_L2_BINDING_V1" || l2_address_be32), signed raw by the bootstrap key
  const bindingDigest = keccak256(
    concatHex([toHex(new TextEncoder().encode("OBSIDION_L2_BINDING_V1")), user.toString() as Hex]),
  )
  const bindingSig = await bootstrap.sign({ hash: bindingDigest })

  const [dX, dY] = pubkeyXY(domainOwner)
  const [bX, bY] = pubkeyXY(bootstrap)

  return {
    witness: {
      nameHash,
      nonce: new Uint8Array(nonce),
      deadline,
      claimSig: sigToRS(claimSig),
      bootstrapPubKeyX: bX,
      bootstrapPubKeyY: bY,
      bindingSig: sigToRS(bindingSig),
    },
    identity: {
      bootstrapPk,
      bootstrapAddress: bootstrap.address,
      oxideAccount,
      pubkeys: {
        domainOwnerPubKeyX: dX,
        domainOwnerPubKeyY: dY,
        bootstrapPubKeyX: bX,
        bootstrapPubKeyY: bY,
      },
    },
  }
}

export interface TestClaimFpcConfig {
  config: ClaimFpcConfig
  policy: ClaimFpcPolicy
}

/** The deploy-time config for tests: synthetic L1 constants + the given whitelist entries. */

export async function makeTestClaimFpcConfig(
  entries: ClaimFpcWhitelistEntry[],
  opts?: {
    maxDailyTx?: number
    refillPeriodSeconds?: bigint
    /** Sponsored fee-per-gas (both dimensions); the circuit prices the entrypoint overhead at it. */
    maxFeePerGas?: bigint
    /** Public skim-pool claim secret `refuel` consumes messages with. */
    claimSecret?: Fr
  },
): Promise<TestClaimFpcConfig> {
  const domainOwner = privateKeyToAccount(DOMAIN_OWNER_PK)
  const [ownerX, ownerY] = pubkeyXY(domainOwner)
  const [xHi, xLo] = bytes32ToFieldPair(ownerX)
  const [yHi, yLo] = bytes32ToFieldPair(ownerY)
  const [hi, lo] = bytes32ToFieldPair(registryDomainSeparator())
  const policy = await buildClaimFpcPolicy(entries)
  const config: ClaimFpcConfig = {
    domain_owner_pub_key_x_hi: xHi,
    domain_owner_pub_key_x_lo: xLo,
    domain_owner_pub_key_y_hi: yHi,
    domain_owner_pub_key_y_lo: yLo,
    registry_domain_separator_hi: hi,
    registry_domain_separator_lo: lo,
    factory_address: new Fr(BigInt(FACTORY_ADDRESS)),
    implementation_address: new Fr(BigInt(IMPLEMENTATION_ADDRESS)),
    max_daily_tx: opts?.maxDailyTx ?? 10,
    refill_period: opts?.refillPeriodSeconds ?? 86400n,
    max_fee_per_da_gas: opts?.maxFeePerGas ?? 10n ** 15n,
    max_fee_per_l2_gas: opts?.maxFeePerGas ?? 10n ** 15n,
    policy_root: policy.root,
    claim_secret: opts?.claimSecret ?? new Fr(0x746573745f736b696dn), // "test_skim"
  }
  return { config, policy }
}

/**
 * The ClaimFPC artifact. Exported because a BY_SELF policy entry needs the FPC's own selector,
 * and the policy root rides the `configure` config — so tests need it before `setupClaimFPC` runs.
 */
export async function getClaimFPCArtifact(): Promise<ContractArtifact> {
  const artifactJson = await import(
    "../../../contracts/src/artifacts/target/claim_fpc/claim_fpc-ClaimFPC.json",
    { with: { type: "json" } }
  )
  return loadContractArtifact(artifactJson.default as unknown as NoirCompiledContract)
}

export interface ClaimFPCFixture {
  fpcAddress: AztecAddress
  fpcArtifact: ContractArtifact
  config: ClaimFpcConfig
  policy: ClaimFpcPolicy
}

/** Deploy a ClaimFPC with `config` and bridge it fee juice. */
export async function setupClaimFPC(
  wallet: ObsidionWalletTest,
  deployerAccount: BaseAccount,
  sponsoredFeePaymentMethod: SponsoredFeePaymentMethod,
  deploymentConfig: TestClaimFpcConfig,
): Promise<ClaimFPCFixture> {
  const { config, policy } = deploymentConfig
  const node = wallet.node
  const fpcArtifact = await getClaimFPCArtifact()

  // Random salt: production uses the fixed CLAIM_FPC_SALT for a deterministic address, but tests
  // deploy several differently-configured instances against one sandbox and configure is one-shot.
  console.log("Deploying ClaimFPC...")
  const passwordHash = await claimFpcPasswordHash(TEST_CLAIM_FPC_PASSWORD)
  const deployment = ClaimFPCContract.deploy(wallet, fpcArtifact, passwordHash, {
    salt: Fr.random(),
    universalDeploy: true,
  })
  const deployed = await deployment.send({
    from: deployerAccount.getAddress(),
    fee: { paymentMethod: sponsoredFeePaymentMethod },
  })
  const fpcAddress = deployed.contract.address
  console.log("ClaimFPC deployed at:", fpcAddress.toString())

  const fpcInstance = await node.getContract(fpcAddress)
  await wallet.registerContract(fpcInstance!, fpcArtifact)

  console.log("Configuring ClaimFPC...")
  await ClaimFPCContract.at(fpcAddress, fpcArtifact, wallet)
    .methods.configure(TEST_CLAIM_FPC_PASSWORD, config)
    .send({
      from: deployerAccount.getAddress(),
      fee: { paymentMethod: sponsoredFeePaymentMethod },
    })

  console.log("Bridging fee juice to ClaimFPC...")
  const hdAccount = mnemonicToAccount(ANVIL_TEST_MNEMONIC, { addressIndex: 0 })
  const l1Client = createExtendedL1Client(
    [CORE_L1_RPC_URL.LOCAL],
    hdAccount,
    createEthereumChain([CORE_L1_RPC_URL.LOCAL], L1_CHAIN_ID.LOCAL).chainInfo,
  )
  const portalManager = await L1FeeJuicePortalManager.new(node, l1Client, createLogger("FeeJuice"))
  const feeJuiceContract = FeeJuiceContract.at(
    (await node.getProtocolContractAddresses()).feeJuice,
    wallet,
  )
  const bridgeResult = await portalManager.bridgeTokensPublic(fpcAddress, FEE_JUICE_AMOUNT, true)
  // Sandbox mines only on txs, so a fixed empty-tx count races the inbox lag —
  // this helper keeps nudging blocks until the message is ready.
  await waitForSandboxL1ToL2Message(
    wallet,
    deployerAccount,
    Fr.fromHexString(bridgeResult.messageHash),
    { timeoutSeconds: 120 },
  )
  await feeJuiceContract.methods
    .claim(
      fpcAddress,
      bridgeResult.claimAmount,
      bridgeResult.claimSecret,
      bridgeResult.messageLeafIndex,
    )
    .send({ from: deployerAccount.getAddress() })

  return { fpcAddress, fpcArtifact, config, policy }
}

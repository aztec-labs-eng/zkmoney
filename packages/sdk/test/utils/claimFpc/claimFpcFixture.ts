/**
 * ClaimFPC test fixture: a synthetic oxide identity (domain owner + bootstrap key, CREATE2 account
 * prediction, EIP-712 NameClaim + L2 binding signatures — byte-identical to the L1 Registry /
 * OxideAccountFactory shapes) plus deploy-and-fund of the FPC itself.
 */

import { type AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import type { ContractArtifact } from "@aztec-labs/aztec.js/abi"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { SponsoredFeePaymentMethod } from "@aztec-labs/aztec.js/fee"
import { L1FeeJuicePortalManager } from "@aztec-labs/aztec.js/ethereum"
import { createExtendedL1Client } from "@aztec-labs/ethereum/client"
import { createEthereumChain } from "@aztec-labs/ethereum/chain"
import { FeeJuiceContract } from "@aztec-labs/aztec.js/protocol"
import { loadContractArtifact } from "@aztec-labs/stdlib/abi"
import { InboxAbi } from "@aztec-foundation/l1-artifacts/InboxAbi"
import { computeSecretHash } from "@aztec-labs/stdlib/hash"
import type { NoirCompiledContract } from "@aztec-labs/stdlib/noir"
import { computeSaltedInitializationHash, type ContractInstance } from "@aztec-labs/stdlib/contract"
import { createLogger } from "@aztec-labs/foundation/log"
import type { BaseAccount } from "@aztec-labs/aztec.js/account"
import { sharedStack } from "@obsidion/e2e-harness/suite-client"
import {
  concatHex,
  domainSeparator,
  encodeAbiParameters,
  keccak256,
  parseEventLogs,
  toBytes,
  toHex,
  type Hex,
} from "viem"
import { generatePrivateKey, mnemonicToAccount, privateKeyToAccount } from "viem/accounts"
import { buildNameClaimTypedData } from "@obsidion/l1-contracts/name_registry.js"
import { predictAccountAddressLocally } from "@obsidion/l1-contracts/account.js"
import type { ObsidionWalletTest } from "../../../src/obsidion/ObsidionWalletTest.js"
import { ClaimFPCContract } from "@obsidion/contracts"
import { waitForBridgeMessage } from "../helper.js"
import { claimFpcPasswordHash } from "../../../src/feePaymentMethod/claimFpc/claimFpcRefuel.js"
import { L1_CHAIN_ID } from "../../../src/utils/constants.js"
import {
  ANVIL_TEST_MNEMONIC,
  CLAIM_FPC_MAX_BATCH_DA_GAS,
  CLAIM_FPC_MAX_BATCH_L2_GAS,
  L1_RPC_URL as CORE_L1_RPC_URL,
} from "@obsidion/core/constants"
import {
  KIND_BY_ANY,
  type ClaimFpcConfig,
  type ClaimFpcGateKind,
  type ClaimFpcGateWitness,
  type ClaimFpcRail,
  type ClaimFpcRailPolicy,
  type ClaimFpcWhitelistEntry,
  type ClassWitnessInput,
  type NameClaimWitness,
  type OxideAccountBinding,
  bytes32ToFieldPair,
  buildClaimFpcPolicy,
  gateSelector,
  padClaimFpcRails,
  railByName,
} from "../../../src/feePaymentMethod/claimFpc/claimSponsoredCall.js"
import { bootstrapKeyProof } from "../../../src/feePaymentMethod/claimFpc/bootstrapKeyWitness.js"
import {
  REGISTRATION_MESSAGE_SECRET,
  nameOwnershipMessageContent,
} from "../../../src/services/name/registrationMessage.js"

/** The sandbox anvil, overridable like `oxideTokenSandbox`. */
const SANDBOX_L1_RPC = process.env.SANDBOX_L1_RPC_URL || CORE_L1_RPC_URL.LOCAL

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
 * The production-shaped policy entry: one `ByAny` leaf whose per-batch budget is the shared cap
 * constants at `maxFeePerGas` — any private, non-FPC call dispatches under it.
 */
export function byAnyEntry(maxFeePerGas: bigint = TEST_MAX_FEE_PER_GAS): ClaimFpcWhitelistEntry {
  return {
    kind: KIND_BY_ANY,
    target: Fr.ZERO,
    selector: Fr.ZERO,
    max_fee:
      BigInt(CLAIM_FPC_MAX_BATCH_DA_GAS) * maxFeePerGas +
      BigInt(CLAIM_FPC_MAX_BATCH_L2_GAS) * maxFeePerGas,
  }
}

/** A NameClaim witness as the gate-dispatch ABI takes it. */
export function nameClaimGate(witness: NameClaimWitness): ClaimFpcGateWitness {
  return { kind: "nameClaim", ...witness }
}

/** The witness of a rail with no gate: none. A subscribe naming it is how a test shows the refusal. */
export function noGate(): ClaimFpcGateWitness {
  return { kind: "none" }
}

/**
 * A registration-gated subscriber's L1 side: the bootstrap key, the OxideAccount it CREATE2-derives,
 * and the name the portal attests that account holds. The gate re-derives the account from the key,
 * so these three are what a message is about.
 */
export interface TestRegistrant {
  bootstrapPk: Hex
  oxideAccount: Hex
  nameHash: Uint8Array
}

export function makeTestRegistrant(nameHash?: Uint8Array): TestRegistrant {
  const bootstrapPk = generatePrivateKey()
  return {
    bootstrapPk,
    oxideAccount: predictOxideAccount(privateKeyToAccount(bootstrapPk).address),
    nameHash: nameHash ?? new Uint8Array(Fr.random().toBuffer()),
  }
}

/**
 * The registration gate's witness: the registrant's key proof plus the message's leaf index.
 * `proveWith` swaps in another key's witness while keeping the registrant's pubkey, which is how a
 * test reaches the key assert instead of failing on the message.
 */
export function registrationGate(
  registrant: TestRegistrant,
  message: { leafIndex: bigint },
  opts?: { proveWith?: Hex },
): ClaimFpcGateWitness {
  const proof = bootstrapKeyProof(BigInt(registrant.bootstrapPk))
  const keyWitness = opts?.proveWith
    ? bootstrapKeyProof(BigInt(opts.proveWith)).keyWitness
    : proof.keyWitness
  return {
    kind: "registration",
    nameHash: registrant.nameHash,
    bootstrapPubKeyX: proof.bootstrapPubKeyX,
    bootstrapPubKeyY: proof.bootstrapPubKeyY,
    keyWitness,
    leafIndex: new Fr(message.leafIndex),
  }
}

/**
 * The anvil EOA the fixtures pin as `name_portal_address` — an EOA rather than a deployed portal
 * because the gate only checks WHO sent the message, and an EOA can send it on a test chain. Index
 * 5 keeps it clear of the deployer at index 0, which the "another sender" cases use.
 */
export function testNamePortalAccount(addressIndex = 5) {
  return mnemonicToAccount(ANVIL_TEST_MNEMONIC, { addressIndex })
}

/** An L1 client signing as `account`, on the local chain the sandbox runs against. */
export function testL1Client(account: ReturnType<typeof mnemonicToAccount>) {
  return createExtendedL1Client(
    [SANDBOX_L1_RPC],
    account,
    createEthereumChain([SANDBOX_L1_RPC], L1_CHAIN_ID.LOCAL).chainInfo,
  )
}

/**
 * Send the L1->L2 message a registration-gated rail admits on, standing in for oxide's NamePortal.
 * Returns the leaf index the gate takes as a witness plus the message hash callers wait on.
 */
export async function sendRegistrationMessage(
  l1: ReturnType<typeof testL1Client>,
  inbox: Hex,
  fpc: AztecAddress,
  registrant: Pick<TestRegistrant, "bootstrapPk" | "nameHash">,
  opts: { rollupVersion: number; secret?: Fr },
): Promise<{ leafIndex: bigint; messageHash: Fr }> {
  const content = nameOwnershipMessageContent(
    EthAddress.fromString(privateKeyToAccount(registrant.bootstrapPk).address),
    Buffer.from(registrant.nameHash),
  )
  const secretHash = await computeSecretHash(opts.secret ?? REGISTRATION_MESSAGE_SECRET)
  const args = [
    { actor: fpc.toString() as Hex, version: BigInt(opts.rollupVersion) },
    content.toString() as Hex,
    secretHash.toString() as Hex,
  ] as const
  const txHash = await l1.writeContract({
    address: inbox,
    abi: InboxAbi,
    functionName: "sendL2Message",
    args,
    account: l1.account!,
    chain: l1.chain,
  })
  const receipt = await l1.waitForTransactionReceipt({ hash: txHash })
  // Read the leaf from the receipt: a message or checkpoint landing first changes its index and hash.
  const [sent] = parseEventLogs({
    abi: InboxAbi,
    logs: receipt.logs.filter((log) => log.address.toLowerCase() === inbox.toLowerCase()),
    eventName: "MessageSent",
  })
  if (!sent) throw new Error(`Inbox MessageSent missing from L1 tx ${txHash}`)
  return { messageHash: Fr.fromHexString(sent.args.hash), leafIndex: sent.args.message.index }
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
 * What the NameClaim gate rests on: the registrant's bootstrap pubkey, and its signature over
 * keccak("OBSIDION_L2_BINDING_V1" || l2_address_be32) — signed raw, so the digest is the message.
 */
async function bindingFor(
  user: AztecAddress,
  registrant: TestRegistrant,
  signBindingWith?: Hex,
): Promise<OxideAccountBinding> {
  const [x, y] = pubkeyXY(privateKeyToAccount(registrant.bootstrapPk))
  const signer = privateKeyToAccount(signBindingWith ?? registrant.bootstrapPk)
  const bindingSig = await signer.sign({
    hash: keccak256(
      concatHex([
        toHex(new TextEncoder().encode("OBSIDION_L2_BINDING_V1")),
        user.toString() as Hex,
      ]),
    ),
  })
  return {
    nameHash: registrant.nameHash,
    bootstrapPubKeyX: x,
    bootstrapPubKeyY: y,
    bindingSig: sigToRS(bindingSig),
  }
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
  deployed?: { nameRegistry: Hex; accountFactory: Hex; domainOwnerKey: Hex },
): Promise<{ witness: NameClaimWitness; identity: SyntheticOxideIdentity }> {
  const domainOwner = privateKeyToAccount(deployed?.domainOwnerKey ?? DOMAIN_OWNER_PK)
  const bootstrap = privateKeyToAccount(bootstrapPk)
  const oxideAccount = deployed
    ? predictAccountAddressLocally(deployed.accountFactory, bootstrap.address)
    : predictOxideAccount(bootstrap.address)

  const nonce = Fr.random().toBuffer()
  const deadlineValue = BigInt(Math.floor(Date.now() / 1000) + 3600)
  const deadline = toBytes(toHex(deadlineValue, { size: 32 }))

  const claimData = {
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
  } as const
  const claimSig = await domainOwner.signTypedData(
    deployed
      ? buildNameClaimTypedData({
          chainId: L1_CHAIN,
          nameRegistry: deployed.nameRegistry,
          nameHash: toHex(nameHash),
          userAddress: oxideAccount,
          nonce: BigInt(toHex(nonce)),
          deadline: deadlineValue,
        })
      : claimData,
  )

  const [dX, dY] = pubkeyXY(domainOwner)
  const [bX, bY] = pubkeyXY(bootstrap)

  return {
    witness: {
      ...(await bindingFor(user, { bootstrapPk, oxideAccount, nameHash })),
      nonce: new Uint8Array(nonce),
      deadline,
      claimSig: sigToRS(claimSig),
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

/** One rail of a test deployment: the name clients declare, its gate, policy and allowance. */
export interface TestRailSpec {
  name: string
  gate: ClaimFpcGateKind
  entries: ClaimFpcWhitelistEntry[]
  maxTx?: number
  refillPeriodSeconds?: bigint
}

/** The rail names the fixtures deploy, matching the shipped deployment's (backend RailSpec[]). */
export const TEST_RAIL_REGISTRATION_BROADCAST = "registration-broadcast"
export const TEST_RAIL_REGISTERED = "registered"
export const TEST_RAIL_VOUCHER = "voucher"

export interface TestClaimFpcConfig {
  config: ClaimFpcConfig
  rails: ClaimFpcRailPolicy[]
}

/**
 * The deploy-time config for tests: synthetic L1 constants plus the given rails. Rail order is the
 * `rail_id` — the same contract between deployment and client the published manifest carries.
 */
export async function makeTestClaimFpcConfig(
  specs: TestRailSpec[],
  opts?: {
    /** Sponsored fee-per-gas (both dimensions); the circuit prices the entrypoint overhead at it. */
    maxFeePerGas?: bigint
    /** Public skim-pool claim secret `refuel` consumes messages with. */
    claimSecret?: Fr
    /** The only L1 sender a registration gate accepts; defaults to `testNamePortalAccount()`. */
    namePortalAddress?: Hex
    deployedIdentity?: {
      nameRegistry: Hex
      accountFactory: Hex
      accountImplementation: Hex
      domainOwnerKey: Hex
    }
  },
): Promise<TestClaimFpcConfig> {
  const identity = opts?.deployedIdentity
  const domainOwner = privateKeyToAccount(identity?.domainOwnerKey ?? DOMAIN_OWNER_PK)
  const [ownerX, ownerY] = pubkeyXY(domainOwner)
  const [xHi, xLo] = bytes32ToFieldPair(ownerX)
  const [yHi, yLo] = bytes32ToFieldPair(ownerY)
  const [hi, lo] = bytes32ToFieldPair(
    identity
      ? toBytes(
          domainSeparator({
            domain: buildNameClaimTypedData({
              chainId: L1_CHAIN,
              nameRegistry: identity.nameRegistry,
              nameHash: `0x${"00".repeat(32)}`,
              userAddress: identity.accountFactory,
              nonce: 0n,
              deadline: 0n,
            }).domain,
          }),
        )
      : registryDomainSeparator(),
  )
  const artifact = await getClaimFPCArtifact()

  const rails: ClaimFpcRailPolicy[] = []
  const configured: ClaimFpcRail[] = []
  for (const [railId, spec] of specs.entries()) {
    const policy = await buildClaimFpcPolicy(spec.entries)
    rails.push({ railId, name: spec.name, gate: spec.gate, policy })
    configured.push({
      gate_selector: (await gateSelector(artifact, spec.gate)).toField(),
      policy_root: policy.root,
      max_tx: spec.maxTx ?? 10,
      refill_period: spec.refillPeriodSeconds ?? 86400n,
    })
  }

  const config: ClaimFpcConfig = {
    domain_owner_pub_key_x_hi: xHi,
    domain_owner_pub_key_x_lo: xLo,
    domain_owner_pub_key_y_hi: yHi,
    domain_owner_pub_key_y_lo: yLo,
    registry_domain_separator_hi: hi,
    registry_domain_separator_lo: lo,
    factory_address: new Fr(BigInt(identity?.accountFactory ?? FACTORY_ADDRESS)),
    implementation_address: new Fr(
      BigInt(identity?.accountImplementation ?? IMPLEMENTATION_ADDRESS),
    ),
    // An EOA: this sender has to be able to put a real message in the Inbox.
    name_portal_address: new Fr(BigInt(opts?.namePortalAddress ?? testNamePortalAccount().address)),
    max_fee_per_da_gas: opts?.maxFeePerGas ?? 10n ** 15n,
    max_fee_per_l2_gas: opts?.maxFeePerGas ?? 10n ** 15n,
    rails: padClaimFpcRails(configured),
    claim_secret: opts?.claimSecret ?? new Fr(0x746573745f736b696dn), // "test_skim"
  }
  return { config, rails }
}

/** The production-shaped open rail: one `ByAny` leaf, refilling daily, plus any leaves a test adds. */
export function openRailSpec(opts?: {
  name?: string
  gate?: ClaimFpcGateKind
  maxTx?: number
  refillPeriodSeconds?: bigint
  maxFeePerGas?: bigint
}): TestRailSpec {
  return {
    name: opts?.name ?? TEST_RAIL_REGISTERED,
    gate: opts?.gate ?? "nameClaim",
    entries: [byAnyEntry(opts?.maxFeePerGas)],
    maxTx: opts?.maxTx,
    refillPeriodSeconds: opts?.refillPeriodSeconds,
  }
}

/** The shipped voucher rail: entered by gift alone, the open rail's own policy, single-use notes,
 * no refill. */
export function voucherRailSpec(opts?: { name?: string; maxFeePerGas?: bigint }): TestRailSpec {
  return {
    name: opts?.name ?? TEST_RAIL_VOUCHER,
    gate: "none",
    entries: [byAnyEntry(opts?.maxFeePerGas)],
    maxTx: 1,
    refillPeriodSeconds: 0n,
  }
}

/**
 * The ClaimFPC artifact. Exported because a BY_SELF policy entry needs the FPC's own selector,
 * and the policy root rides the `configure` config — so tests need it before `setupClaimFPC` runs.
 */
export async function getClaimFPCArtifact(): Promise<ContractArtifact> {
  const artifactJson = await import(
    "../../../../contracts/src/artifacts/target/claim_fpc/claim_fpc-ClaimFPC.json",
    { with: { type: "json" } }
  )
  return loadContractArtifact(artifactJson.default as unknown as NoirCompiledContract)
}

export interface ClaimFPCFixture {
  fpcAddress: AztecAddress
  fpcArtifact: ContractArtifact
  config: ClaimFpcConfig
  rails: ClaimFpcRailPolicy[]
}

/** The rail a test declares by name, the way a client resolves one from the published manifest. */
export function fixtureRail(fpc: ClaimFPCFixture, name: string): ClaimFpcRailPolicy {
  return railByName(fpc.rails, name)
}

/** Deploy a ClaimFPC with `config` and bridge it fee juice. */
export async function setupClaimFPC(
  wallet: ObsidionWalletTest,
  deployerAccount: BaseAccount,
  sponsoredFeePaymentMethod: SponsoredFeePaymentMethod,
  deploymentConfig: TestClaimFpcConfig,
): Promise<ClaimFPCFixture> {
  const { config, rails } = deploymentConfig
  const node = wallet.node
  const fpcArtifact = await getClaimFPCArtifact()

  // Random salt: production uses each network's pinned salt for a deterministic address, but tests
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
  // A key of its own per bridge: ClaimFPC files deploy side by side, and a shared L1 sender
  // races on its nonce.
  const hdAccount = privateKeyToAccount(
    sharedStack() ? (process.env.E2E_L1_PRIVATE_KEY as Hex) : generatePrivateKey(),
  )
  const l1Client = createExtendedL1Client(
    [SANDBOX_L1_RPC],
    hdAccount,
    createEthereumChain([SANDBOX_L1_RPC], L1_CHAIN_ID.LOCAL).chainInfo,
  )
  if (!sharedStack())
    await l1Client.request({
      method: "anvil_setBalance",
      params: [hdAccount.address, `0x${(10n ** 20n).toString(16)}`],
    } as never)
  const portalManager = await L1FeeJuicePortalManager.new(node, l1Client, createLogger("FeeJuice"))
  const feeJuiceContract = FeeJuiceContract.withWallet(wallet)
  const bridgeResult = await portalManager.bridgeTokensPublic(fpcAddress, FEE_JUICE_AMOUNT, true)
  // Sandbox mines only on txs, so a fixed empty-tx count races the inbox lag —
  // this helper keeps nudging blocks until the message is ready.
  await waitForBridgeMessage(node, Fr.fromHexString(bridgeResult.messageHash), {
    timeoutSeconds: 120,
  })
  await feeJuiceContract.methods
    .claim(
      fpcAddress,
      bridgeResult.claimAmount,
      bridgeResult.claimSecret,
      bridgeResult.messageLeafIndex,
    )
    .send({ from: deployerAccount.getAddress() })

  return { fpcAddress, fpcArtifact, config, rails }
}

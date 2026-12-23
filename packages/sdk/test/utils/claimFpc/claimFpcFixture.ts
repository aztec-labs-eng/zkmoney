/**
 * ClaimFPC test fixture: a synthetic oxide identity (domain owner + bootstrap key, CREATE2 account
 * prediction, EIP-712 NameClaim signatures — byte-identical to the L1 Registry /
 * OxideAccountFactory shapes) plus deploy-and-fund of the FPC itself.
 */

import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import type { ContractArtifact } from "@aztec-labs/aztec.js/abi"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import type { SponsoredFeePaymentMethod } from "@aztec-labs/aztec.js/fee"
import { L1FeeJuicePortalManager } from "@aztec-labs/aztec.js/ethereum"
import { createExtendedL1Client } from "@aztec-labs/ethereum/client"
import { createEthereumChain } from "@aztec-labs/ethereum/chain"
import { FeeJuiceContract } from "@aztec-labs/aztec.js/protocol"
import { loadContractArtifact } from "@aztec-labs/stdlib/abi"
import { InboxAbi } from "@aztec-foundation/l1-artifacts/InboxAbi"
import { computeSecretHash } from "@aztec-labs/stdlib/hash"
import type { NoirCompiledContract } from "@aztec-labs/stdlib/noir"
import type { TxHash } from "@aztec-labs/stdlib/tx"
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
import { ANVIL_TEST_MNEMONIC, L1_RPC_URL as CORE_L1_RPC_URL } from "@obsidion/core/constants"
import {
  type ClaimFpcConfig,
  type ClaimFpcGateKind,
  type ClaimFpcGateWitness,
  type ClaimFpcRail,
  type ClaimFpcRailPolicy,
  type ClaimFpcRailTerms,
  type ClaimFpcWhitelistEntry,
  type ClassWitnessInput,
  type MigrationWitness,
  type NameClaimWitness,
  bytes32ToFieldPair,
  buildClaimFpcPolicy,
  gateSelector,
  nameClaimNonce,
  padClaimFpcRails,
  railByName,
} from "../../../src/feePaymentMethod/claimFpc/claimSponsoredCall.js"
import { byAnyEntry } from "../../../src/feePaymentMethod/claimFpc/policyEntries.js"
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

/** One AZTEC, in base units. */
export const AZTEC = 10n ** 18n

/** The allowance and relay caps a test rail has unless its spec says otherwise. */
export const TEST_RAIL_TERMS: ClaimFpcRailTerms = {
  allowance: 500n * AZTEC,
  refillPeriod: 86400n,
  maxAztecPerGas: AZTEC / 1000n,
  maxPriorityAztecPerGas: AZTEC / 5000n,
  maxRelayTip: 50n * AZTEC,
  maxLatencyTip: 300n * AZTEC,
}

/** A NameClaim witness as the gate-dispatch ABI takes it. */
export function nameClaimGate(witness: NameClaimWitness): ClaimFpcGateWitness {
  return { kind: "nameClaim", ...witness }
}

/** A migration witness as the gate-dispatch ABI takes it. */
export function migrationGate(witness: MigrationWitness): ClaimFpcGateWitness {
  return { kind: "migration", ...witness }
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
 * The L2 recipient the fixtures' registration gates accept a message for. Every test FPC names it,
 * as every ClaimFPC of one rollup names one recipient, and none of them is deployed at it.
 */
export const TEST_NAME_PORTAL_RECIPIENT = AztecAddress.fromBigIntUnsafe(0x9a7e0fc1a1n)

/**
 * Send the L1->L2 message a registration-gated rail admits on, standing in for oxide's NamePortal.
 * Returns the leaf index the gate takes as a witness plus the message hash callers wait on.
 */
export async function sendRegistrationMessage(
  l1: ReturnType<typeof testL1Client>,
  inbox: Hex,
  recipient: AztecAddress,
  registrant: Pick<TestRegistrant, "bootstrapPk" | "nameHash">,
  opts: { rollupVersion: number; secret?: Fr },
): Promise<{ leafIndex: bigint; messageHash: Fr }> {
  const content = nameOwnershipMessageContent(
    EthAddress.fromString(privateKeyToAccount(registrant.bootstrapPk).address),
    Buffer.from(registrant.nameHash),
  )
  const secretHash = await computeSecretHash(opts.secret ?? REGISTRATION_MESSAGE_SECRET)
  const args = [
    { actor: recipient.toString() as Hex, version: BigInt(opts.rollupVersion) },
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

/** The registry domain the test claims are signed under, synthetic or deployed. */
function nameClaimTypedData(
  claim: { nameHash: Uint8Array; account: Hex; nonce: bigint; deadline: bigint },
  deployed?: { nameRegistry: Hex },
) {
  if (deployed) {
    return buildNameClaimTypedData({
      chainId: L1_CHAIN,
      nameRegistry: deployed.nameRegistry,
      nameHash: toHex(claim.nameHash),
      userAddress: claim.account,
      nonce: claim.nonce,
      deadline: claim.deadline,
    })
  }
  return {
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
      nameHash: toHex(claim.nameHash),
      userAddress: claim.account,
      nonce: claim.nonce,
      deadline: claim.deadline,
    },
  } as const
}

function identityOf(
  bootstrapPk: Hex,
  oxideAccount: Hex,
  domainOwner: { publicKey: Hex },
): SyntheticOxideIdentity {
  const bootstrap = privateKeyToAccount(bootstrapPk)
  const [dX, dY] = pubkeyXY(domainOwner)
  const [bX, bY] = pubkeyXY(bootstrap)
  return {
    bootstrapPk,
    bootstrapAddress: bootstrap.address,
    oxideAccount,
    pubkeys: {
      domainOwnerPubKeyX: dX,
      domainOwnerPubKeyY: dY,
      bootstrapPubKeyX: bX,
      bootstrapPubKeyY: bY,
    },
  }
}

/**
 * A NameClaim gate witness: a bootstrap key, the OxideAccount it derives, and the domain owner's
 * NameClaim over that account, whose nonce names `user` (`nameClaimNonce`). `signNonceFor` signs
 * the nonce of another L2 address, which is how a test shows the gate refuses it.
 */
export async function makeNameClaimWitness(
  user: AztecAddress,
  nameHash: Uint8Array,
  bootstrapPk: Hex,
  deployed?: { nameRegistry: Hex; accountFactory: Hex; domainOwnerKey: Hex },
  opts?: { r?: Fr; signNonceFor?: AztecAddress; deadline?: bigint },
): Promise<{ witness: NameClaimWitness; identity: SyntheticOxideIdentity }> {
  const domainOwner = privateKeyToAccount(deployed?.domainOwnerKey ?? DOMAIN_OWNER_PK)
  const bootstrap = privateKeyToAccount(bootstrapPk)
  const oxideAccount = deployed
    ? predictAccountAddressLocally(deployed.accountFactory, bootstrap.address)
    : predictOxideAccount(bootstrap.address)

  const r = opts?.r ?? Fr.random()
  const nonce = await nameClaimNonce(opts?.signNonceFor ?? user, r)
  const deadlineValue = opts?.deadline ?? BigInt(Math.floor(Date.now() / 1000) + 3600)
  const claimSig = await domainOwner.signTypedData(
    nameClaimTypedData(
      { nameHash, account: oxideAccount, nonce: BigInt(toHex(nonce)), deadline: deadlineValue },
      deployed,
    ),
  )

  return {
    witness: {
      nameHash,
      account: toBytes(oxideAccount),
      r,
      deadline: toBytes(toHex(deadlineValue, { size: 32 })),
      claimSig: sigToRS(claimSig),
    },
    identity: identityOf(bootstrapPk, oxideAccount, domainOwner),
  }
}

/** The deadline the test configs take as the migration cutoff. */
export const TEST_MIGRATION_CLAIM_DEADLINE = 1794082763n

/**
 * A migration gate witness: a bootstrap key and the domain owner's NameClaim over the account it
 * derives, with any nonce. `deadline` defaults to the cutoff, the newest claim the gate admits.
 * `signFor` signs the claim over another account, which is how a test shows the gate derives it.
 */
export async function makeMigrationWitness(
  nameHash: Uint8Array,
  bootstrapPk: Hex,
  opts?: { deadline?: bigint; nonce?: bigint; signFor?: Hex },
): Promise<{ witness: MigrationWitness; identity: SyntheticOxideIdentity }> {
  const domainOwner = privateKeyToAccount(DOMAIN_OWNER_PK)
  const oxideAccount = predictOxideAccount(privateKeyToAccount(bootstrapPk).address)
  const nonce = opts?.nonce ?? Fr.random().toBigInt()
  const deadline = opts?.deadline ?? TEST_MIGRATION_CLAIM_DEADLINE
  const claimSig = await domainOwner.signTypedData(
    nameClaimTypedData({ nameHash, account: opts?.signFor ?? oxideAccount, nonce, deadline }),
  )
  return {
    witness: {
      ...bootstrapKeyProof(BigInt(bootstrapPk)),
      nameHash,
      nonce: toBytes(toHex(nonce, { size: 32 })),
      deadline: toBytes(toHex(deadline, { size: 32 })),
      claimSig: sigToRS(claimSig),
    },
    identity: identityOf(bootstrapPk, oxideAccount, domainOwner),
  }
}

/** One rail of a test deployment: the name clients declare, its gate, its policy, and the terms
 *  that differ from `TEST_RAIL_TERMS`. */
export interface TestRailSpec extends Partial<ClaimFpcRailTerms> {
  name: string
  gate: ClaimFpcGateKind
  entries: ClaimFpcWhitelistEntry[]
}

/** The rail names the fixtures deploy, matching the shipped deployment's (backend RailSpec[]). */
export const TEST_RAIL_REGISTRATION = "registration"
export const TEST_RAIL_REGISTERED = "registered"
export const TEST_RAIL_VOUCHER = "voucher"
export const TEST_RAIL_MIGRATION = "migration"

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
    /** Public skim-pool claim secret `refuel` consumes messages with. */
    claimSecret?: Fr
    /** The ledger the rails' relays go to. Unset, a rail can request none. */
    relayLedger?: AztecAddress
    /** The recipient a registration gate's message names; defaults to `TEST_NAME_PORTAL_RECIPIENT`. */
    namePortalRecipient?: AztecAddress
    /** The newest NameClaim deadline the migration gate admits. */
    migrationClaimDeadline?: bigint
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
            }).domain!,
          }),
        )
      : registryDomainSeparator(),
  )
  const artifact = await getClaimFPCArtifact()

  const relayLedger = opts?.relayLedger ?? AztecAddress.ZERO
  const rails: ClaimFpcRailPolicy[] = []
  const configured: ClaimFpcRail[] = []
  for (const [railId, spec] of specs.entries()) {
    const { name, gate, entries, ...overrides } = spec
    const terms = { ...TEST_RAIL_TERMS, ...overrides }
    const policy = await buildClaimFpcPolicy(entries, relayLedger)
    rails.push({ railId, name, gate, policy, ...terms })
    configured.push({
      gate_selector: (await gateSelector(artifact, gate)).toField(),
      policy_root: policy.root,
      allowance: terms.allowance,
      refill_period: terms.refillPeriod,
      max_aztec_per_gas: terms.maxAztecPerGas,
      max_priority_aztec_per_gas: terms.maxPriorityAztecPerGas,
      max_relay_tip: terms.maxRelayTip,
      max_latency_tip: terms.maxLatencyTip,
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
    name_portal_recipient: opts?.namePortalRecipient ?? TEST_NAME_PORTAL_RECIPIENT,
    migration_claim_deadline: opts?.migrationClaimDeadline ?? TEST_MIGRATION_CLAIM_DEADLINE,
    relay_ledger: relayLedger,
    rails: padClaimFpcRails(configured),
    claim_secret: opts?.claimSecret ?? new Fr(0x746573745f736b696dn), // "test_skim"
  }
  return { config, rails }
}

/** The production-shaped open rail: one `ByAny` leaf, refilling daily, plus any terms a test sets. */
export function openRailSpec(
  opts?: Partial<ClaimFpcRailTerms> & { name?: string; gate?: ClaimFpcGateKind },
): TestRailSpec {
  const { name, gate, ...terms } = opts ?? {}
  return {
    name: name ?? TEST_RAIL_REGISTERED,
    gate: gate ?? "nameClaim",
    entries: [byAnyEntry()],
    ...terms,
  }
}

/** The shipped voucher rail: entered by gift alone, the open rail's own policy, single-use notes,
 * no refill. */
export function voucherRailSpec(
  opts?: Partial<ClaimFpcRailTerms> & { name?: string },
): TestRailSpec {
  const { name, ...terms } = opts ?? {}
  return {
    name: name ?? TEST_RAIL_VOUCHER,
    gate: "none",
    entries: [byAnyEntry()],
    refillPeriod: 0n,
    ...terms,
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

/** The most fee juice the tx could cost: what the ClaimFPC takes from the allowance for it. */
export async function txFeeLimit(
  node: Pick<AztecNode, "getTxByHash">,
  txHash: TxHash,
): Promise<bigint> {
  const tx = await node.getTxByHash(txHash)
  if (!tx) throw new Error(`tx ${txHash.toString()} is not in the node's pool`)
  return tx.data.constants.txContext.gasSettings.getFeeLimit().toBigInt()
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

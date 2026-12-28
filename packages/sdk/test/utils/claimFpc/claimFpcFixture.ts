/**
 * ClaimFPC test fixture: a synthetic oxide identity (domain owner + bootstrap key, CREATE2 account
 * prediction, EIP-712 NameClaim signatures — byte-identical to the L1 Registry /
 * OxideAccountFactory shapes) plus deploy-and-fund of the FPC itself.
 */

import { type AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import type { SponsoredFeePaymentMethod } from "@aztec-labs/aztec.js/fee"
import { L1FeeJuicePortalManager } from "@aztec-labs/aztec.js/ethereum"
import { createExtendedL1Client } from "@aztec-labs/ethereum/client"
import { createEthereumChain } from "@aztec-labs/ethereum/chain"
import { FeeJuiceContract } from "@aztec-labs/aztec.js/protocol"
import { InboxAbi } from "@aztec-foundation/l1-artifacts/InboxAbi"
import { computeSecretHash } from "@aztec-labs/stdlib/hash"
import type { TxHash } from "@aztec-labs/stdlib/tx"
import { createLogger } from "@aztec-labs/foundation/log"
import type { BaseAccount } from "@aztec-labs/aztec.js/account"
import { sharedStack } from "@obsidion/e2e-harness/suite-client"
import {
  concatHex,
  encodeAbiParameters,
  keccak256,
  parseEventLogs,
  toBytes,
  toHex,
  type Hex,
} from "viem"
import { generatePrivateKey, privateKeyToAccount, type mnemonicToAccount } from "viem/accounts"
import {
  buildDepositReceiptTypedData,
  buildNameClaimTypedData,
} from "@obsidion/l1-contracts/name_registry.js"
import { predictAccountAddressLocally } from "@obsidion/l1-contracts/account.js"
import type { ObsidionWalletTest } from "../../../src/obsidion/ObsidionWalletTest.js"
import { ClaimFPCContract } from "@obsidion/contracts"
import { waitForBridgeMessage } from "../helper.js"
import { L1_CHAIN_ID } from "../../../src/utils/constants.js"
import { L1_RPC_URL as CORE_L1_RPC_URL } from "@obsidion/core/constants"
import {
  claimFpcConfigHash,
  railByName,
  type ClaimFpcRail,
  type ParsedClaimFpcConfig,
} from "../../../src/feePaymentMethod/claimFpc/claimFpcConfig.js"
import {
  nameClaimNonce,
  type ClaimFpcGateWitness,
  type DepositReceiptWitness,
  type MigrationWitness,
  type NameClaimWitness,
} from "../../../src/feePaymentMethod/claimFpc/claimSponsoredCall.js"
import { bootstrapKeyProof } from "../../../src/feePaymentMethod/claimFpc/bootstrapKeyWitness.js"
import {
  registerSponsorFpc,
  type ClaimSponsorContext,
  type DeployedClaimFpc,
} from "../../../src/services/claimFpc/claimSponsor.js"
import {
  REGISTRATION_MESSAGE_SECRET,
  nameOwnershipMessageContent,
} from "../../../src/services/name/registrationMessage.js"
import {
  SYNTHETIC_IDENTITY,
  TEST_MIGRATION_CLAIM_DEADLINE,
  getClaimFPCArtifact,
  type TestClaimFpcIdentity,
} from "./testClaimFpcConfig.js"

export * from "./testClaimFpcConfig.js"

/** The sandbox anvil, overridable like `oxideTokenSandbox`. */
const SANDBOX_L1_RPC = process.env.SANDBOX_L1_RPC_URL || CORE_L1_RPC_URL.LOCAL

const FEE_JUICE_AMOUNT = 1000000000000000000000n // 1e21

/** A NameClaim witness as the gate-dispatch ABI takes it. */
export function nameClaimGate(witness: NameClaimWitness): ClaimFpcGateWitness {
  return { kind: "nameClaim", ...witness }
}

/** A deposit receipt as the gate-dispatch ABI takes it. */
export function depositReceiptGate(witness: DepositReceiptWitness): ClaimFpcGateWitness {
  return { kind: "depositReceipt", ...witness }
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

/** OxideAccountFactory.predictAccountAddress: OZ ERC-1167 clone with immutable args, salt 0. */
export function predictOxideAccount(bootstrap: Hex): Hex {
  const initCode = concatHex([
    "0x61004d3d81600a3d39f3363d3d373d3d3d363d73",
    SYNTHETIC_IDENTITY.accountImplementation,
    "0x5af43d82803e903d91602b57fd5bf3",
    encodeAbiParameters([{ type: "address" }], [bootstrap]),
  ])
  const digest = keccak256(
    concatHex([
      "0xff",
      SYNTHETIC_IDENTITY.accountFactory,
      toHex(0n, { size: 32 }),
      keccak256(initCode),
    ]),
  )
  return `0x${digest.slice(26)}` as Hex
}

function sigToRS(sig: Hex): Uint8Array {
  return toBytes(sig).slice(0, 64)
}

const nameClaimTypedData = (
  claim: { nameHash: Uint8Array; account: Hex; nonce: bigint; deadline: bigint },
  { nameRegistry }: Pick<TestClaimFpcIdentity, "nameRegistry"> = SYNTHETIC_IDENTITY,
) =>
  buildNameClaimTypedData({
    chainId: L1_CHAIN_ID.LOCAL,
    nameRegistry,
    nameHash: toHex(claim.nameHash),
    userAddress: claim.account,
    nonce: claim.nonce,
    deadline: claim.deadline,
  })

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
  deployed?: Omit<TestClaimFpcIdentity, "accountImplementation">,
  opts?: { r?: Fr; signNonceFor?: AztecAddress; deadline?: bigint },
): Promise<{ witness: NameClaimWitness; identity: SyntheticOxideIdentity }> {
  const domainOwner = privateKeyToAccount((deployed ?? SYNTHETIC_IDENTITY).domainOwnerKey)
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

/**
 * A deposit receipt gate witness: the domain owner's receipt, good until `validUntil`, for the
 * sign-up whose NameClaim names `user`. `signFor` signs the receipt of another L2 address, which is
 * how a test shows the gate refuses it.
 */
export async function makeDepositReceiptWitness(
  user: AztecAddress,
  validUntil: bigint,
  opts?: { signFor?: AztecAddress },
): Promise<DepositReceiptWitness> {
  const r = Fr.random()
  const receipt = buildDepositReceiptTypedData({
    chainId: L1_CHAIN_ID.LOCAL,
    nameRegistry: SYNTHETIC_IDENTITY.nameRegistry,
    claimNonce: BigInt(toHex(await nameClaimNonce(opts?.signFor ?? user, r))),
    validUntil,
  })
  const domainOwner = privateKeyToAccount(SYNTHETIC_IDENTITY.domainOwnerKey)
  return { r, validUntil, receiptSig: sigToRS(await domainOwner.signTypedData(receipt)) }
}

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
  const domainOwner = privateKeyToAccount(SYNTHETIC_IDENTITY.domainOwnerKey)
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

export interface ClaimFPCFixture extends DeployedClaimFpc {
  rails: ClaimFpcRail[]
}

/** The rail a test declares by name, the way a client resolves one from the published config. */
export function fixtureRail(fpc: Pick<ClaimFPCFixture, "rails">, name: string): ClaimFpcRail {
  return railByName(fpc.rails, name)
}

/** The rail `name` of a test FPC, as a sponsored batch rides it. */
export function fixtureSponsor(
  { rails, ...fpc }: ClaimFPCFixture,
  name: string,
): ClaimSponsorContext {
  return { ...railByName(rails, name), ...fpc }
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

/** Deploys the ClaimFPC of `config`, registers it in the wallet's PXE and bridges it fee juice. */
export async function setupClaimFPC(
  wallet: ObsidionWalletTest,
  deployerAccount: BaseAccount,
  sponsoredFeePaymentMethod: SponsoredFeePaymentMethod,
  { config, rails }: ParsedClaimFpcConfig,
): Promise<ClaimFPCFixture> {
  const node = wallet.node
  const fpcArtifact = await getClaimFPCArtifact()

  // A random salt: tests deploy several FPCs with one config against one sandbox.
  console.log("Deploying ClaimFPC...")
  const deployment = ClaimFPCContract.deploy(wallet, fpcArtifact, {
    immutablesHash: await claimFpcConfigHash(fpcArtifact, config),
    salt: Fr.random(),
    universalDeploy: true,
  })
  const deployed = await deployment.send({
    from: deployerAccount.getAddress(),
    fee: { paymentMethod: sponsoredFeePaymentMethod },
  })
  const fpcAddress = deployed.contract.address
  console.log("ClaimFPC deployed at:", fpcAddress.toString())
  await registerSponsorFpc(wallet, { fpcAddress, fpcArtifact, config })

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

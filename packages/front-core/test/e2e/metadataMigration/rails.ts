import { NO_FROM } from "@aztec-labs/aztec.js/account"
import { EthAddress, type AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { FunctionCall } from "@aztec-labs/stdlib/abi"
import { getBootstrapOwner } from "@obsidion/l1-contracts/account.js"
import { NamePortalAbi, OxideAccountFactoryAbi } from "@obsidion/l1-contracts/artifacts.js"
import { bootstrapKeyProof } from "@obsidion/sdk"
import { encodeFunctionData, toBytes, toHex, type Address, type Hex } from "viem"
import { foundry } from "viem/chains"
import {
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
} from "../../../../sdk/src/feePaymentMethod/index.js"
import { hasClaimFpcAllowance } from "../../../../sdk/src/services/claimFpc/claimSponsor.js"
import type {
  MigrationGateWitness,
  UpgradeRailContext,
} from "../../../../sdk/src/services/migration/metadataMigration.js"
import { readNameClaimLog } from "../../../../sdk/src/services/name/nameClaimLog.js"
import {
  findRegistrationMessage,
  registrationInbox,
} from "../../../../sdk/src/services/name/registrationMessage.js"
import { waitForSandboxL1ToL2Message } from "../../../../sdk/src/utils/helper.js"
import {
  AZTEC,
  TEST_NAME_PORTAL_RECIPIENT,
  TEST_RAIL_MIGRATION,
  TEST_RAIL_REGISTERED,
  TEST_RAIL_TERMS,
  fixtureSponsor,
  makeTestClaimFpcConfig,
  setupClaimFPC,
  type ClaimFPCFixture,
} from "../../../../sdk/test/utils/claimFpc/claimFpcFixture.js"
import { fundRelayBalance } from "../../../../sdk/test/utils/claimFpc/releaseFixture.js"
import type { OxideTokenSandbox } from "../../../../sdk/test/utils/oxide/oxideTokenSandbox.js"
import type { RelayFixture } from "../../../../sdk/test/utils/relay/relayFixture.js"
import { METADATA_CLAIM_DEADLINE, METADATA_DOMAIN_KEY } from "./fixture"

/** The migration rail's allowance: an upgrade's account update and refunds, at any L1 fee the rail's terms take. */
const MIGRATION_ALLOWANCE = 12_000n * AZTEC
/** The seconds after which the migration rail's allowance refills. */
const MIGRATION_REFILL_PERIOD = 7n * 86_400n
/** The ClaimFPC's relay balance: both rails' allowances, so a rail refuses a request before the balance does. */
const RELAY_BALANCE = MIGRATION_ALLOWANCE + TEST_RAIL_TERMS.allowance

/**
 * The destination's ClaimFPC, with the two rails an upgrade rides. Its gates read the sandbox's name registry and
 * NamePortal, and `relay`'s ledger holds its relay balance.
 */
export async function deployMigrationClaimFpc(
  sandbox: OxideTokenSandbox,
  relay: RelayFixture,
): Promise<ClaimFPCFixture> {
  const { wallet, accounts, sponsoredFeePaymentMethod } = sandbox
  const { publicClient, l1Deployment: d } = sandbox.oxideStack
  const fpc = await setupClaimFPC(
    wallet,
    accounts[0]!,
    sponsoredFeePaymentMethod,
    await makeTestClaimFpcConfig(
      [
        {
          name: TEST_RAIL_MIGRATION,
          gate: "migration",
          allowance: MIGRATION_ALLOWANCE,
          refillPeriod: MIGRATION_REFILL_PERIOD,
        },
        { name: TEST_RAIL_REGISTERED, gate: "registration" },
      ],
      {
        relayLedger: relay.ledger.address,
        namePortalAddress: d.namePortal,
        migrationClaimDeadline: METADATA_CLAIM_DEADLINE,
        identity: {
          nameRegistry: d.nameRegistry,
          accountFactory: d.accountFactory!,
          accountImplementation: await publicClient.readContract({
            address: d.accountFactory!,
            abi: OxideAccountFactoryAbi,
            functionName: "implementation",
          }),
          domainOwnerKey: METADATA_DOMAIN_KEY,
        },
      },
    ),
  )
  await fundRelayBalance(sandbox, relay, fpc.fpcAddress, RELAY_BALANCE)
  return fpc
}

/**
 * The NamePortal's attestation of `owner`'s name to `recipient` on the sandbox's rollup, as a registration sends it.
 */
export async function notifyName(
  sandbox: OxideTokenSandbox,
  owner: Address,
  recipient: AztecAddress,
): Promise<void> {
  const { publicClient, relayerWallet, l1Deployment: d } = sandbox.oxideStack
  const hash = await relayerWallet.sendTransaction({
    account: relayerWallet.account!,
    chain: relayerWallet.chain,
    to: d.namePortal!,
    data: encodeFunctionData({
      abi: NamePortalAbi,
      functionName: "notify",
      args: [owner, recipient.toString(), sandbox.rollupVersion],
    }),
  })
  if ((await publicClient.waitForTransactionReceipt({ hash })).status !== "success")
    throw new Error("The NamePortal refused the name notification")
}

/** The account an upgrade moves: its address on the destination, its OxideAccount, its bootstrap key and its name. */
export interface UpgradingAccount {
  user: AztecAddress
  owner: Address
  bootstrapKey: Hex
  nameHash: Hex
}

/** `account`'s two rails on `fpc`, and what its wallet does on them around an upgrade. */
export function upgradeRails(
  sandbox: OxideTokenSandbox,
  fpc: ClaimFPCFixture,
  { user, owner, bootstrapKey, nameHash }: UpgradingAccount,
) {
  const { wallet } = sandbox
  const { publicClient, l1Deployment: d } = sandbox.oxideStack
  const rail = (name: string): UpgradeRailContext => ({ ...fixtureSponsor(fpc, name), user })
  const registered = rail(TEST_RAIL_REGISTERED)
  const sponsored = { from: NO_FROM, sendMessagesAs: user, additionalScopes: [user] }
  return {
    migration: rail(TEST_RAIL_MIGRATION),
    registered,
    /**
     * The migration gate's witness, as the wallet builds it: the name claim the registry logged, and the key's proof.
     */
    migrationGate: async (): Promise<MigrationGateWitness> => {
      const claim = await readNameClaimLog(publicClient, d.nameRegistry, owner)
      if (!claim) throw new Error("The registry logged no name claim for the account")
      return {
        kind: "migration",
        nameHash: toBytes(claim.nameHash),
        ...bootstrapKeyProof(BigInt(bootstrapKey)),
        nonce: toBytes(toHex(BigInt(claim.nonce), { size: 32 })),
        deadline: toBytes(toHex(BigInt(claim.deadline), { size: 32 })),
        claimSig: toBytes(claim.signature).slice(0, 64),
      }
    },
    /** Whether the account holds `rail`'s allowance. */
    holds: ({ railId }: UpgradeRailContext) =>
      hasClaimFpcAllowance(wallet, fpc.fpcAddress, fpc.fpcArtifact, user, railId),
    /**
     * Opens the registered rail in a batch of `innerCalls`: its gate reads the NamePortal's attestation of the
     * account's name in the Inbox.
     */
    openRegistered: async (innerCalls: FunctionCall[]): Promise<void> => {
      const info = await wallet.node.getNodeInfo()
      const message = await findRegistrationMessage(
        registrationInbox(publicClient, info.l1ContractAddresses.inboxAddress),
        wallet.node,
        {
          fpc: TEST_NAME_PORTAL_RECIPIENT,
          namePortal: EthAddress.fromString(d.namePortal!),
          bootstrap: EthAddress.fromString(await getBootstrapOwner(publicClient, owner)),
          nameHash: Buffer.from(toBytes(nameHash)),
          rollupVersion: info.rollupVersion,
          l1ChainId: foundry.id,
        },
      )
      if (!message) throw new Error("The Inbox holds no name notification for the account")
      await waitForSandboxL1ToL2Message(wallet.node, message.messageHash)
      await wallet.sendTx(
        await buildClaimSubscribePayload({
          ...registered,
          innerCalls,
          gate: {
            kind: "registration",
            nameHash: toBytes(nameHash),
            ...bootstrapKeyProof(BigInt(bootstrapKey)),
            leafIndex: new Fr(message.leafIndex),
          },
        }),
        sponsored,
      )
    },
    /** A transaction of `innerCalls` that the registered rail sponsors. */
    spendRegistered: async (innerCalls: FunctionCall[]): Promise<void> => {
      await wallet.sendTx(await buildClaimSponsorPayload({ ...registered, innerCalls }), sponsored)
    },
  }
}

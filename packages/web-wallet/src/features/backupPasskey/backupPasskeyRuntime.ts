import { EthAddress } from "@aztec-labs/aztec.js/addresses"
import { TxHash } from "@aztec-labs/stdlib/tx"
import { WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import {
  deriveStealthKey,
  observeSipas,
  planMove,
  pubkeyToR1KeyArg,
  signAccountUserOp,
  unreadDeposits,
  type BackupRotationRecord,
  type RotationFlowDeps,
  type SignInput,
} from "@obsidion/front-core"
import { base64UrlToBytes, runBackupPasskeyCreation } from "@obsidion/passkey-web"
import {
  assertBackupSweepProfitable,
  buildBackupSweep,
  ContractService,
  fundingAmount,
  isWithdrawalSpent,
  nextOperationId,
  prepareBackupRotation,
  quoteBackupSweep,
  readBridgeDestination,
  readRotationFundability,
  readSpendShape,
  readTokenBalanceAt,
  RotationRouteNotLiveError,
  UnprofitableSweepError,
  verifyPersistedRotation,
  type BackupPasskeyAdd,
  type FundingAmount,
  type BackupRotationTuple,
  type ObsidionAccount,
  type ObsidionWallet,
  type PersistedRotation,
  type RotationIntent,
} from "@obsidion/sdk"
import { CANONICAL_ENTRY_POINT_V08, getUserOpHash, userOpOfIntent } from "@oxide/l1-contracts"
import { bytesToHex, formatUnits, type Address, type Hex, type PublicClient } from "viem"
import { getConfig } from "../../config/env"
import { getWebOxideToken } from "../../config/classArtifacts"
import {
  getFeeTokenBridgeTuple,
  l1PublicClient,
  oxideEnvFor,
  requireTupleField,
} from "../../config/oxideTuple"
import { trackBackupPasskeyAdd } from "../../lib/backupPasskeyTelemetry"
import { activeTabSince } from "../../platform/activeTabSince"
import { oxideAccountPasskey } from "../../platform/auth/oxideAccountPasskey"
import { getAuthService } from "../../platform/auth/useAuthenticator"
import { loadWalletIdentity } from "../identity/walletIdentity"
import { claimSponsorContext } from "../onboarding/claimSponsorship"
import { RAIL_REGISTERED } from "../onboarding/rails"
import { unlockedSessionKeys } from "../onboarding/registrationResume"
import { runOperation } from "../operations/operations"
import { l2TokenService } from "../token/l2TokenService"
import { currentTxAmountCap, teeSignerOfToken } from "../token/oxideToken"
import {
  currentDeployment,
  getWithdrawalStore,
  noteSponsoredMine,
  runBurn,
  withdrawalOptions,
} from "../withdraw/withdrawGateway"
import { RotationStepUnavailableError, type BackupAddDeps } from "./backupPasskeyAdd"
import { getBackupRotationStore } from "./backupRotationStore"
import { publishRotationAddress, republishRotationAddress } from "./rotationPublish"

/** One id per load of the page: the life of the wallet its sends are seeded under. */
const WALLET_LIFE = crypto.randomUUID()

/**
 * The name the backup passkey is created under: the account's tag, or a short form of the owner
 * for an identity without one. Either fits the user handle's name budget.
 */
export function backupUserName(handle: string | undefined, owner: Address): string {
  return handle || `${owner.slice(0, 6)}…${owner.slice(-4)}`
}

/**
 * What the deposit address holds once the funding is released: the withdrawal of `saved` (the live
 * amount before a plan is saved) less the withdrawal's current charges. Undefined once that no longer
 * covers the route's own charges and minimum credit, so the saved funding cannot be swept.
 */
export function sweepFunding(live: FundingAmount, saved: string | undefined): bigint | undefined {
  const b = live.breakdown
  const withdrawn = saved === undefined ? live.amount : BigInt(saved)
  const held = withdrawn - b.withdrawalFee - b.proverTip - b.relayerTip
  return held >= b.sweepTip + b.beneficiaryFee + b.minCredited ? held : undefined
}

/** The token's service for `account` with the co-signer its sponsored sends go through. */
async function sponsoredTokenService(
  wallet: ObsidionWallet,
  account: ObsidionAccount,
  token: string,
) {
  const [service, signer] = await Promise.all([
    l2TokenService(wallet, account, token),
    teeSignerOfToken(token),
  ])
  service.setTeeSigner(signer)
  return service
}

/** The session's root key as the flows name it: 64 bytes x‖y, hex, no prefix. */
async function sessionRootKey(wallet: ObsidionWallet) {
  const keys = await unlockedSessionKeys(wallet)
  if (!keys) throw new Error("wallet locked")
  return { keys, rootPubkeyHex: keys.pubkeyHex.slice(2) }
}

/**
 * The add's dependencies for the signed-in session and the account the record names: the session
 * key is the root key, the auth service creates the passkey, and the page's store keeps the record.
 * Nothing here reads the account's key list. The add attempt is not reported.
 */
export async function buildBackupAddDeps(input: {
  wallet: ObsidionWallet
  owner: Address
}): Promise<BackupAddDeps> {
  const auth = getAuthService()
  const { keys } = await sessionRootKey(input.wallet)
  const userName = backupUserName(loadWalletIdentity()?.handle, input.owner)
  return {
    owner: input.owner,
    masterKey: () => new Uint8Array(keys.secretKey.toBuffer()),
    create: (ceremony, observe, signal) =>
      auth.createBackupPasskey(runBackupPasskeyCreation, ceremony, {
        userName,
        observe,
        ...(signal ? { signal } : {}),
      }),
    track: trackBackupPasskeyAdd,
    store: getBackupRotationStore(),
  }
}

/** The flow's dependencies plus the one read the panel runs before signing. */
export interface BackupFlowDeps extends RotationFlowDeps {
  /** The change for the record's backup, priced and planned over the chain now. */
  prepare(record: BackupRotationRecord): Promise<SignInput>
}

type SessionRootKey = Awaited<ReturnType<typeof sessionRootKey>>

/** The two-key address of the root key and `pubkeyHex`, as the account contract derives it. */
const twoKeyAddress = (wallet: ObsidionWallet, session: SessionRootKey, pubkeyHex: string) =>
  wallet.deriveAccountAddress(session.keys.secretKey, [session.rootPubkeyHex, pubkeyHex])

const addPubkeyHex = (add: BackupPasskeyAdd) => `${add.pubkey.qx.slice(2)}${add.pubkey.qy.slice(2)}`

/**
 * Everything the rotation flow runs against for `owner`, on this session's keys: the L1 reads over
 * the fee token bridge's deployment, the root passkey's signature, the deposit address's rail record
 * and broadcast, and the funding withdrawal through the wallet's burn path. The re-root and the move
 * refuse with `RotationStepUnavailableError`.
 */
export async function buildBackupFlowDeps(input: {
  wallet: ObsidionWallet
  owner: Address
}): Promise<BackupFlowDeps> {
  const { wallet, owner } = input
  const config = getConfig()
  const client = l1PublicClient(config)
  const session = await sessionRootKey(wallet)
  const { keys, rootPubkeyHex } = session
  const envTuple = await getFeeTokenBridgeTuple(config)
  const [tuple, env] = await Promise.all([
    readBridgeDestination(client, envTuple),
    oxideEnvFor(config),
  ])
  const plainWithdrawalExecutor = requireTupleField(envTuple, "plainWithdrawalExecutor") as Address
  const l2Token = requireTupleField(envTuple, "l2Token")
  const store = getBackupRotationStore()
  const contractService = ContractService.getInstance()

  const userOpHash = (rotation: Pick<PersistedRotation, "intent">) =>
    getUserOpHash(client, CANONICAL_ENTRY_POINT_V08, userOpOfIntent(rotation.intent))
  /** The persisted change in the shape the sdk's readers take. */
  const rotationIntent = async (rotation: PersistedRotation): Promise<RotationIntent> => {
    const recipient = await twoKeyAddress(wallet, session, addPubkeyHex(rotation.add))
    return {
      sharedSecretSalt: rotation.sharedSecretSalt,
      newRecord: { ...rotation.builtOver, l2Address: recipient.toString() as Hex },
      intent: rotation.intent,
      deployArgs: rotation.deployArgs,
      sipa: rotation.sipa,
      userOpHash: await userOpHash(rotation),
    }
  }
  const liveFunding = () => fundingAmount(client, { tuple, plainWithdrawalExecutor, proverTip: 0n })
  const finalizedBlock = () => client.getBlock({ blockTag: "finalized" })
  /** Reads pinned to the finalized block, for the portal's release check. */
  const finalizedClient = {
    ...client,
    readContract: (args: Parameters<PublicClient["readContract"]>[0]) =>
      client.readContract({ ...args, blockTag: "finalized" } as never),
  } as PublicClient

  return {
    store,
    now: Date.now,
    mintAttemptId: () => crypto.randomUUID(),
    activeSince: activeTabSince(),
    session: WALLET_LIFE,

    verify: (rotation) =>
      verifyPersistedRotation(client, rotation, tuple, {
        derive: (set) =>
          wallet.deriveAccountAddress(
            keys.secretKey,
            set.map((key) => `${key.qx.slice(2)}${key.qy.slice(2)}`),
          ),
        publicKey: deriveStealthKey(keys.secretKey).publicKey,
        resolverOperator: env.resolver.owner as Address,
      }),
    fundability: async (rotation) =>
      readRotationFundability(client, {
        rotation: await rotationIntent(rotation),
        expectedKeys: rotation.expectedKeys,
        builtOver: rotation.builtOver,
        add: rotation.add,
        implementation: rotation.implementation,
        sipaFactory: tuple.factory,
      }),
    // The sweep is quoted over what the deposit address holds once the saved funding is released,
    // against the route's charges read live.
    route: async (rotation) => {
      let live: FundingAmount
      try {
        live = await liveFunding()
      } catch (err) {
        if (err instanceof RotationRouteNotLiveError) return "route"
        throw err
      }
      const funding = sweepFunding(live, (await store.get(owner))?.plan?.fundingAmount)
      if (funding === undefined) return "route"
      const operation = await buildBackupSweep(
        client,
        await rotationIntent(rotation),
        rotation.signature,
        tuple,
      )
      const quote = await quoteSweep(client, tuple, {
        operation,
        owner,
        sipa: rotation.sipa,
        funding,
      })
      try {
        assertBackupSweepProfitable(quote)
      } catch (err) {
        if (err instanceof UnprofitableSweepError) return "route"
        throw err
      }
      return "ok"
    },

    l1: {
      finalizedBlock: async () => {
        const block = await finalizedBlock()
        return { number: Number(block.number), hash: block.hash }
      },
      isFinal: async ({ blockNumber, blockHash }) => {
        const [at, finalized] = await Promise.all([
          client.getBlock({ blockNumber: BigInt(blockNumber) }),
          finalizedBlock(),
        ])
        return at.hash === blockHash && finalized.number >= BigInt(blockNumber)
      },
      sipaBalance: (sipa, at = "finalized") => readTokenBalanceAt(client, tuple.token, sipa, at),
      // A subject the observation could not read is left out of `observed`: that is no answer.
      sweep: async (sipa, fromBlock) => {
        const commitment = (await store.get(owner))?.rotation?.intent.recipientCommitment
        if (!commitment) throw new Error("no signed rotation to read the sweep for")
        const head = await client.getBlockNumber()
        const { observed } = await observeSipas(client, {
          portals: [tuple.portal],
          tokens: [tuple.token],
          subjects: [{ address: sipa, commitment, fromBlock: BigInt(fromBlock), inflows: false }],
          head,
        })
        const seen = observed.get(sipa.toLowerCase())
        if (!seen) throw new Error("the sweep read did not complete")
        const sweep = seen.sweeps[0]
        if (!sweep) return undefined
        return {
          index: sweep.index.toString(),
          blockNumber: Number(sweep.blockNumber),
          blockHash: sweep.blockHash,
          credited: sweep.amount,
        }
      },
      releaseFinal: (withdrawalId) =>
        isWithdrawalSpent(finalizedClient, tuple.portal, withdrawalId as Hex),
    },
    node: {
      getTxReceipt: async (txHash) => {
        const receipt = await wallet.node.getTxReceipt(TxHash.fromString(txHash))
        return {
          status: receipt.status,
          blockNumber: receipt.blockNumber,
          blockHash: receipt.blockHash?.toString(),
          executionResult: receipt.executionResult,
        }
      },
      finalizedTimestampMs: async () => {
        const block = await wallet.node.getBlockData("finalized")
        if (!block) throw new Error("no finalized block")
        return Number(block.header.globalVariables.timestamp) * 1000
      },
    },
    tracker: {
      row: async (localId) => {
        const rows = getWithdrawalStore()
        await rows.load()
        const row = rows.get(localId)
        return row
          ? {
              phase: row.phase,
              l2TxHash: row.l2TxHash,
              withdrawalId: row.withdrawalId,
              startTime: row.startTime,
              recipient: row.recipient,
            }
          : undefined
      },
      stamp: async (localId, txHash) => {
        const rows = getWithdrawalStore()
        await rows.load()
        await rows.patch(
          localId,
          { phase: "submitting", l2TxHash: txHash as Hex },
          { strict: true },
        )
      },
    },

    prepare: async (record) => {
      const envelopeHex = record.backup.envelopeHex
      if (!envelopeHex) throw new Error("the backup's envelope has left the record")
      const identity = loadWalletIdentity()
      if (!identity) throw new Error("no wallet identity")
      const add: BackupPasskeyAdd = {
        pubkey: pubkeyToR1KeyArg(record.backup.pubkeyHex),
        credentialId: bytesToHex(base64UrlToBytes(record.backup.credentialId)),
        envelope: `0x${envelopeHex}`,
      }
      const recipient = await twoKeyAddress(wallet, session, record.backup.pubkeyHex)
      const token = await getWebOxideToken(wallet, contractService, l2Token)
      const [prepared, funding, shape, cap, head] = await Promise.all([
        prepareBackupRotation(client, {
          tuple,
          owner,
          rootKey: pubkeyToR1KeyArg(rootPubkeyHex),
          recordExpected: {
            l2Address: identity.address as Hex,
            rollupVersion: tuple.rollupVersion,
          },
          add,
          recipient,
        }),
        liveFunding(),
        readSpendShape(wallet, token, keys.account.getAddress()),
        currentTxAmountCap(),
        client.getBlockNumber(),
      ])
      const { rotation } = prepared
      return {
        prepared: {
          owner,
          intent: rotation.intent,
          sharedSecretSalt: rotation.sharedSecretSalt,
          nonce: rotation.intent.nonce,
          builtOver: prepared.builtOver,
          expectedKeys: prepared.expectedKeys,
          implementation: prepared.implementation,
          deployArgs: rotation.deployArgs,
          sipa: rotation.sipa,
          add: prepared.add,
        },
        plan: {
          address: recipient.toString(),
          fundingAmount: funding.amount.toString(),
          credited: funding.credited.toString(),
          approvals: 1,
          moves: planMove(shape, cap, unreadDeposits(shape)).m,
        },
        fromBlock: Number(head),
      }
    },
    sign: async (prepared) => {
      const passkey = await oxideAccountPasskey(keys.authProvider)
      if (!passkey) throw new Error("the session key is not a passkey")
      const recipient = await twoKeyAddress(wallet, session, addPubkeyHex(prepared.add))
      return signAccountUserOp(
        { client, passkey },
        { intent: prepared.intent, userOpHash: await userOpHash(prepared) },
        {
          owner,
          metadataRegistry: tuple.metadataRegistry,
          namePortal: tuple.namePortal,
          rollupVersion: tuple.rollupVersion,
          add: prepared.add,
          record: prepared.builtOver,
          recipient: recipient.toString() as Hex,
        },
      )
    },
    publish: (record, rotation) =>
      publishRotationAddress({
        owner,
        record,
        rotation,
        l1ChainId: config.l1ChainId,
        token: tuple.token,
      }),
    republish: async (record) => {
      await republishRotationAddress(owner, record, async () =>
        Number(await wallet.node.getBlockNumber()),
      )
    },
    fund: async (record, funding, onTxHash) => {
      const plan = record.plan
      const sipa = record.rotation?.sipa
      if (!plan || !sipa) throw new Error("nothing signed to fund")
      const amount = BigInt(plan.fundingAmount)
      const tokenService = await sponsoredTokenService(wallet, keys.account, l2Token)
      const [token, sponsor, deployment] = await Promise.all([
        tokenService.fetchTokenInformation(),
        claimSponsorContext({ wallet, account: keys.account, contractService }, RAIL_REGISTERED),
        currentDeployment(envTuple),
      ])
      const { result } = await runOperation(
        {
          operationId: nextOperationId("withdraw"),
          flow: "withdraw",
          summary: "Backup passkey funding",
        },
        (op) =>
          runBurn({
            op,
            wallet,
            localId: funding.localId,
            record: {
              intent: "backup",
              recipient: sipa,
              recipientProvenance: "saved-recipient",
              amount: formatUnits(amount, token.decimals),
              rawAmount: amount.toString(),
              relayerTip: WITHDRAW_RELAYER_TIP.toString(),
              tokenSymbol: token.symbol,
              tokenDecimals: token.decimals,
              phase: "submitting",
              startTime: Date.now(),
              deployment,
            },
            burn: () =>
              tokenService.exitToL1PrivateSponsored(
                EthAddress.fromString(sipa),
                amount.toString(),
                sponsor,
                {
                  userAccount: keys.account,
                  useRawAmount: true,
                  withdrawal: withdrawalOptions(envTuple),
                  proverTip: 0n,
                  operationId: op.operationId,
                  onTxHash,
                },
              ),
            reportContext: "backup:fund",
          }),
      )
      if (!result) return
      noteSponsoredMine({ wallet, account: keys.account, contractService }, sponsor, "funding")
    },
    reroot: () => {
      throw new RotationStepUnavailableError("reroot")
    },
    move: {
      tokens: () => {
        throw new RotationStepUnavailableError("move")
      },
      shape: () => {
        throw new RotationStepUnavailableError("move")
      },
      deposits: () => {
        throw new RotationStepUnavailableError("move")
      },
      cap: 1n,
      usesLeft: () => {
        throw new RotationStepUnavailableError("move")
      },
      send: () => {
        throw new RotationStepUnavailableError("move")
      },
    },
  }
}

function quoteSweep(
  client: PublicClient,
  tuple: BackupRotationTuple,
  args: {
    operation: Awaited<ReturnType<typeof buildBackupSweep>>
    owner: Address
    sipa: Address
    funding: bigint
  },
) {
  return quoteBackupSweep(client, {
    operation: args.operation,
    executor: tuple.operationExecutor,
    sender: args.owner,
    sipa: args.sipa,
    token: tuple.token,
    depositSubsidy: tuple.depositSubsidy,
    funding: args.funding,
  })
}

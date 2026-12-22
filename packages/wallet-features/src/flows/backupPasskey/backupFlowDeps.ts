import { bestEffort, WalletError } from "@obsidion/core/errors"
import { EthAddress } from "@aztec-labs/aztec.js/addresses"
import { AuthWitness } from "@aztec-labs/aztec.js/authorization"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import { bridgeUnderlying, sipaGenerations } from "@obsidion/core/oxide"
import {
  backupLinks,
  deriveBootstrapKey,
  deriveStealthKey,
  FUNDING_STATUS,
  fundingFits,
  loadRecords,
  observeSipas,
  operationIndex,
  payApprovals,
  planPreauthorizedMoves,
  preauthorizedTransfers,
  pubkeyToR1KeyArg,
  signAccountUserOp,
  signatureOf,
  stampWithdrawal,
  unreadDeposits,
  withOperation,
  type BackupRotationRecord,
  type ChainReads,
  type KeyedSession,
  type MovePreauth,
  type Page,
  type PaylinkRecord,
  type ReadonlyStore,
  type RotationFlowDeps,
  type SendAuth,
  type SignInput,
  type Session,
  tokenMetadata,
  type OnboardingKeys,
  type StoredRecoveryMetadata,
  type Write,
  generationFactories,
  within,
  unlockedSessionKeys,
  getOxideToken,
  withdrawalExecutorFee,
  accountRotations,
  l1PublicClient,
  oxideAccountPasskey,
  requireTupleField,
  type ExecutorReads,
  type PageChainCore,
  type SponsorParts,
  INTENTS_PER_SIGNATURE,
} from "@obsidion/front-core/headless"
import {
  RAIL_REGISTERED,
  backupSweepRefused,
  buildBackupSweep,
  chainInfoFields,
  fundingAmount,
  isWithdrawalSpent,
  OxideSipaIntent,
  predictAccountAddressLocally,
  prepareBackupRotation,
  simulateBackupSweep,
  readBridgeDestination,
  readRotationFundability,
  readSpendShape,
  readTokenBalanceAt,
  rotationUserOpHash,
  settledBlockNumber,
  signIntents,
  sipaFactoryOf,
  verifyPersistedRotation,
  type AlphaAuthProvider,
  type BackupPasskeyAdd,
  type CommitSecretInput,
  type FundingAmount,
  type BackupRotationTuple,
  type ObsidionAccount,
  type ObsidionWallet,
  type PersistedRotation,
  type PreauthorizedIntents,
  type RecoveryMetadata,
  type RotationIntent,
} from "@obsidion/sdk"
import { bytesToHex, formatUnits, TransactionReceiptNotFoundError } from "viem"
import type { Address, Hex, PublicClient } from "viem"
import {
  readStrandedToken,
  type StrandedToken,
  type StrandedSession,
} from "../deposit/strandedToken"
import { markCreatedHere } from "../migration/upgradeLock"
import { moveSendFailure } from "./moveSendFailure"
import { runOperation, type RunSession } from "../../operations/operations"
import { flowCancelled } from "../../operations/flowCancelled"
import {
  creatorLinkFor,
  linkRefundable,
  recoverLinkIntent,
  recoverSponsoredLink,
  type SponsoredPaylinkDeps,
  type CheckpointedTipPage,
  type LinkPage,
  type PaylinkSession,
} from "../paylink/sponsoredPaylink"
import { l2TokenService } from "../../token/l2TokenService"
import {
  currentDeployment,
  noteSponsoredMine,
  runBurn,
  withdrawalOptions,
  type BurnSession,
} from "../withdraw/withdrawGateway"
import { readBackupAddTakesMs, type SpeedupPage } from "./backupAddTime"
import {
  backupMoveTokens,
  moveValue,
  moveCap,
  readMoveBalances,
  spendShapes,
  type MoveReads,
} from "./backupMoveTokens"
import { savingsState } from "./backupPasskeyFacts"
import { sponsoredTokenService, walletOutcomeNode, type SponsoredSendPage } from "./sponsoredSends"
import { fundingSummary, moveSummary } from "./fundingFigures"
import { runMoveSend } from "./moveSendOperation"
import { rerootToPasskeySet, sessionChanged, type RerootDeps } from "./rerootToPasskeySet"
import {
  publishRotationAddress,
  republishRotationAddress,
  seedRotationDeposit,
  type RotationDepositInput,
} from "./rotationPublish"

const covering = (auth: SendAuth) => ({
  authwitNonce: Fr.fromHexString(auth.nonce),
  preauthorized: {
    intents: auth.intents.map((i) => Fr.fromHexString(i)),
    ...(auth.witness && { witness: AuthWitness.fromString(auth.witness) }),
  },
})

const WALLET_LIFE = crypto.randomUUID()

export function depositedAmount(live: FundingAmount, withdrawn: bigint): bigint {
  const b = live.breakdown
  return withdrawn - b.withdrawalFee - b.proverTip - b.relayerTip
}

export function sweepFunding(live: FundingAmount, saved: string | undefined): bigint | undefined {
  const b = live.breakdown
  const held = depositedAmount(live, saved === undefined ? live.amount : BigInt(saved))
  return held > b.sweepTip + b.beneficiaryFee ? held : undefined
}

export interface BackupFlowAuth {
  sessionKeys: KeyedSession["auth"]["sessionKeys"]
  providerFor(passkey: {
    credentialId: string
    pubkeyHex: string
    passkeys: readonly string[]
    signal?: () => AbortSignal | undefined
  }): AlphaAuthProvider
  accountRecord(l2Address: string): Promise<RecoveryMetadata | undefined>
  holdsSession(credentialId: string): () => boolean
  stageRecoveryMetadata(w: Write, metas: readonly StoredRecoveryMetadata[]): Promise<void>
  recordLearned(credentialId: string): Promise<void>
  commitSecret(input: CommitSecretInput, stillOwns: () => boolean): Promise<number | false>
  sessionHeld(generation: number): boolean
}

export type BackupFlowSession = Session &
  SponsorParts &
  StrandedSession &
  BurnSession &
  PaylinkSession &
  RunSession &
  RotationDepositInput["session"] & {
    page: Page &
      SpeedupPage &
      SponsoredSendPage &
      CheckpointedTipPage &
      LinkPage & {
        chain: MoveReads &
          ExecutorReads &
          Pick<PageChainCore, "resolveTag"> &
          Pick<ChainReads, "holdingPrice">
      }
    auth: BackupFlowAuth
    device: ReadonlyStore<{ credentialId?: string | null }>
  }

export type RerootSession = Session & {
  page: Page
  auth: BackupFlowAuth
  device: ReadonlyStore<{ credentialId?: string | null }>
}

export async function sessionRootKey(session: KeyedSession, wallet: ObsidionWallet) {
  const keys = await unlockedSessionKeys(session, wallet)
  if (!keys) throw new WalletError("account.locked", "wallet locked")
  return { keys, rootPubkeyHex: keys.pubkeyHex.slice(2) }
}

const FIT_ANSWER_WITHIN_MS = 15_000

export interface BackupFlowDeps extends RotationFlowDeps {
  prepare(record: BackupRotationRecord): Promise<SignInput>
  fundable(): Promise<(amount: bigint) => boolean>
  strandedDeposit(record: BackupRotationRecord): Promise<StrandedToken>
}

export interface BackupFlowFront {
  declined(error: unknown): boolean
  linkFragmentOf(paylink: string): string | null
  credentialIdBytes(credentialId: string): Uint8Array
}

export interface BackupFlowReads {
  l1PublicClient: typeof l1PublicClient
  observeSipas: typeof observeSipas
  getOxideToken: typeof getOxideToken
  readBridgeDestination: typeof readBridgeDestination
  fundingAmount: typeof fundingAmount
  buildBackupSweep: typeof buildBackupSweep
  simulateBackupSweep: typeof simulateBackupSweep
  prepareBackupRotation: typeof prepareBackupRotation
  readSpendShape: typeof readSpendShape
  seedRotationDeposit: typeof seedRotationDeposit
  readStrandedToken: typeof readStrandedToken
  creatorLinkFor: typeof creatorLinkFor
  linkRefundable: typeof linkRefundable
  recoverSponsoredLink: typeof recoverSponsoredLink
}

const flowReads = (): BackupFlowReads => ({
  l1PublicClient,
  observeSipas,
  getOxideToken,
  readBridgeDestination,
  fundingAmount,
  buildBackupSweep,
  simulateBackupSweep,
  prepareBackupRotation,
  readSpendShape,
  seedRotationDeposit,
  readStrandedToken,
  creatorLinkFor,
  linkRefundable,
  recoverSponsoredLink,
})

export interface BackupFlowInput {
  session: BackupFlowSession
  owner: Address
  switchAccount?: (account: ObsidionAccount) => void
  front: BackupFlowFront
  reads?: BackupFlowReads
}

type SessionRootKey = Awaited<ReturnType<typeof sessionRootKey>>

const twoKeyAddress = (wallet: ObsidionWallet, session: SessionRootKey, pubkeyHex: string) =>
  wallet.deriveAccountAddress(session.keys.secretKey, [session.rootPubkeyHex, pubkeyHex])

const keyHex = (key: { qx: string; qy: string }) => `${key.qx.slice(2)}${key.qy.slice(2)}`
const addPubkeyHex = (add: BackupPasskeyAdd) => keyHex(add.pubkey)
const sameHex = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

export function signedChangeFor(
  rotation:
    | {
        expectedKeys: readonly { key: { qx: string; qy: string } }[]
        builtOver: { l2Address: string }
        add: { pubkey: { qx: string; qy: string } }
      }
    | undefined,
  rootPubkeyHex: string,
): { source: string; add: string } {
  if (!rotation) throw new WalletError("backupPasskey.changeUnsigned", "nothing signed to move")
  const root = rotation.expectedKeys[0]?.key
  if (!root || !sameHex(keyHex(root), rootPubkeyHex))
    throw new WalletError("account.firstPasskeyRequired")
  return { source: rotation.builtOver.l2Address, add: keyHex(rotation.add.pubkey) }
}

export function rerootDeps(input: {
  session: RerootSession
  wallet: Pick<ObsidionWallet, "deriveAccountAddress" | "createObsidionAccount">
  secretKey: OnboardingKeys["secretKey"]
  oneKeyAddress: string
  root: { credentialId: string; pubkeyHex: string }
  switchAccount: (account: ObsidionAccount) => void
  stage?: (w: Write, account: ObsidionAccount) => void
}): RerootDeps {
  const { session, wallet, secretKey, oneKeyAddress, root, switchAccount, stage } = input
  const { auth, device, page } = session
  const signer = { credentialId: root.credentialId, pubkey: root.pubkeyHex }
  return {
    derive: async (set) => (await wallet.deriveAccountAddress(secretKey, set)).toString(),
    root,
    rootRecord: () => auth.accountRecord(oneKeyAddress),
    session: () => auth.holdsSession(root.credentialId),
    providerFor: (set) => auth.providerFor({ ...root, passkeys: set }),
    account: (authProvider) => wallet.createObsidionAccount(secretKey, authProvider),
    persist: async (account, records, held) => {
      const accounts = page.platform.session.signedInAccount(session)
      const { prefix } = page.platform.session.activeNamespace(device)
      await accounts.ready
      const completeAddress = account.getCompleteAddress().toString()
      await session.database.write(async (w) => {
        await auth.stageRecoveryMetadata(w, records)
        await accounts.apply({ type: "moved", completeAddress, signer }, w.scoped(prefix))
        stage?.(w, account)
        if (!held()) throw sessionChanged()
      })
      for (const { credentialId } of records) await auth.recordLearned(credentialId)
    },
    commit: async (authProvider) => {
      const generation = await auth.commitSecret(
        { secretKey, authProvider },
        () => device.get().credentialId === root.credentialId,
      )
      if (generation === false || !auth.sessionHeld(generation)) throw sessionChanged()
    },
    moveIdentity: async (account) => {
      const address = account.getAddress().toString()
      const identity = session.identity.get().value
      if (identity) {
        const { rotationMarks } = session
        await rotationMarks.ready
        await page.platform.session.saveIdentity(page, { ...identity, address }, (w) =>
          rotationMarks.moved(identity.address, address, w),
        )
      }
      markCreatedHere(page, address)
    },
    switchAccount,
    savings: () =>
      savingsState(
        session.savingsReplayed.get(),
        session.moves.view.get(),
        session.withdrawals.list.get(),
      ),
  }
}

export async function backupFlowDeps(input: BackupFlowInput): Promise<BackupFlowDeps> {
  const { session, owner, front, reads = flowReads() } = input
  const wallet = await session.wallet.ready()
  const store = accountRotations(session)
  const { config, chain } = session.page
  const client = reads.l1PublicClient(config)
  const { auth, device } = session
  const { credentialId } = device.get()
  if (!credentialId) throw new WalletError("account.locked", "wallet locked")
  const rootKey = await sessionRootKey(session, wallet)
  const { keys, rootPubkeyHex } = rootKey
  const envTuple = await chain.feeTokenBridgeTuple.read()
  const [tuple, env] = await Promise.all([
    reads.readBridgeDestination(client, envTuple),
    chain.oxideEnv.read(),
  ])
  const plainWithdrawalExecutor = requireTupleField(envTuple, "plainWithdrawalExecutor") as Address
  const l2Token = requireTupleField(envTuple, "l2Token")
  const contractService = await session.contractService.ready()
  const sponsorDeps = { session, wallet, account: keys.account, contractService }

  const userOpHash = (rotation: Pick<PersistedRotation, "intent">) =>
    rotationUserOpHash(client, rotation.intent, tuple)
  const rotationIntent = async (rotation: PersistedRotation): Promise<RotationIntent> => {
    const recipient = await twoKeyAddress(wallet, rootKey, addPubkeyHex(rotation.add))
    return {
      sharedSecretSalt: rotation.sharedSecretSalt,
      newRecord: { ...rotation.builtOver, l2Address: recipient.toString() as Hex },
      intent: rotation.intent,
      deployArgs: rotation.deployArgs,
      sipa: rotation.sipa,
      userOpHash: userOpHash(rotation),
    }
  }
  const liveFunding = (proverTip: bigint) =>
    reads.fundingAmount(client, { tuple, plainWithdrawalExecutor, proverTip })
  const settledBlock = async () => {
    const head = await client.getBlockNumber()
    const block = await client.getBlock({ blockNumber: settledBlockNumber(head) })
    return { number: Number(block.number), hash: block.hash }
  }
  let oneKey: Promise<ObsidionAccount> | undefined
  let sending: AbortSignal | undefined
  const oneKeyAccount = async (source: string) => {
    oneKey ??= wallet
      .createObsidionAccount(
        keys.secretKey,
        auth.providerFor({
          credentialId,
          pubkeyHex: rootPubkeyHex,
          passkeys: [rootPubkeyHex],
          signal: () => sending,
        }),
      )
      .catch((err: unknown) => {
        oneKey = undefined
        throw err
      })
    const account = await oneKey
    if (!sameHex(account.getAddress().toString(), source)) {
      throw new WalletError(
        "backupPasskey.changeMismatch",
        "the one-key account is not the signed change's",
      )
    }
    return account
  }
  const signedChange = async () => {
    const record = await store.get(owner)
    const change = signedChangeFor(record?.rotation, rootPubkeyHex)
    const destination = await twoKeyAddress(wallet, rootKey, change.add)
    if (!record?.plan || !sameHex(destination.toString(), record.plan.address)) {
      throw new WalletError(
        "backupPasskey.changeMismatch",
        "the signed change names another address",
      )
    }
    return { ...change, destination }
  }
  const observeDeposit = async (sipa: Address, fromBlock: number) => {
    const commitment = (await store.get(owner))?.rotation?.intent.recipientCommitment
    if (!commitment) {
      throw new WalletError(
        "backupPasskey.changeUnsigned",
        "no signed rotation to read the deposit address for",
      )
    }
    const head = await client.getBlockNumber()
    const { observed } = await reads.observeSipas(client, {
      portals: [tuple.portal],
      tokens: [tuple.token],
      subjects: [{ address: sipa, commitment, fromBlock: BigInt(fromBlock), inflows: false }],
      head,
    })
    const seen = observed.get(sipa.toLowerCase())
    if (!seen)
      throw new WalletError(
        "backupPasskey.depositUnread",
        "the deposit address read did not complete",
      )
    return seen
  }
  const resolveOwnerFactory = async (): Promise<Address> => {
    const bootstrap = deriveBootstrapKey(keys.secretKey).address
    const predicts = (factory: Address) =>
      sameHex(predictAccountAddressLocally(factory, bootstrap), owner)
    if (predicts(env.env.factory)) return env.env.factory
    const generations = await session.page.oxideGenerations(wallet, contractService)
    const found = generationFactories(generations).find(predicts)
    if (!found) {
      throw new WalletError(
        "backupPasskey.noFactory",
        "no account factory predicts the account from this wallet's keys",
      )
    }
    return found
  }
  let factory: Promise<Address> | undefined
  const ownerFactory = () =>
    (factory ??= resolveOwnerFactory().catch((err: unknown) => {
      factory = undefined
      throw err
    }))
  const depositInput = async (record: BackupRotationRecord) => ({
    session,
    record,
    l1ChainId: config.l1ChainId,
    networkId: wallet.networkId,
    token: tuple.token,
    generations: sipaGenerations(envTuple),
    accountFactory: await ownerFactory(),
  })
  const linksOf = async (account: string) => {
    const { paylinks, operations } = session
    const [links, ops] = await Promise.all([
      loadRecords(paylinks.view),
      loadRecords(operations.view),
    ])
    const index = operationIndex(ops)
    return backupLinks(links, (link) => FUNDING_STATUS[withOperation(link, index).funding], {
      account,
      network: wallet.networkId,
      token: l2Token,
      nowSec: Math.floor(session.page.now() / 1000),
    })
  }
  const fragmentOf = (link: PaylinkRecord) =>
    link.paylink ? front.linkFragmentOf(link.paylink) : null
  const linkDeps = async (): Promise<SponsoredPaylinkDeps> =>
    linkDepsOf(await oneKeyAccount((await signedChange()).source))
  const linkDepsOf = async (account: ObsidionAccount): Promise<SponsoredPaylinkDeps> => {
    const [tokenService, teeSigner] = await Promise.all([
      l2TokenService(session.page, account, l2Token),
      chain.teeSignerOfToken(l2Token),
    ])
    tokenService.setTeeSigner(teeSigner)
    return {
      account,
      tokenService,
      teeSigner,
      rollupAddress: wallet.networkId,
      session,
    }
  }
  const plannedMoves = async (amount: bigint) => {
    const user = keys.account.getAddress()
    const [holdings, { open }] = await Promise.all([
      readMoveBalances(
        chain,
        spendShapes(
          wallet,
          user,
          (token) => reads.getOxideToken(wallet, contractService, token),
          reads.readSpendShape,
        ),
      ),
      linksOf(user.toString()),
    ])
    const links = open.flatMap((row) => {
      const link = fragmentOf(row)
      return link ? [{ link, token: l2Token, amount: row.amountAtomic }] : []
    })
    return planPreauthorizedMoves({ pay: { token: l2Token, amount }, holdings, links })
  }
  const moveIntents = async (
    sends: Awaited<ReturnType<typeof plannedMoves>>,
    destination: string,
    fpc: AztecAddress,
  ) => {
    const user = keys.account.getAddress()
    const paylinks = sends.some((send) => "link" in send)
      ? await linkDepsOf(keys.account)
      : undefined
    const to = AztecAddress.fromStringUnsafe(destination)
    return Promise.all(
      sends.map(async (send) => {
        const nonce = Fr.random()
        const intent =
          "link" in send
            ? await recoverLinkIntent(paylinks!, send.link, fpc, nonce)
            : await (
                await sponsoredTokenService(session.page, keys.account, send.token)
              ).sponsoredTransferIntent(user, to, send.amount, { fpcAddress: fpc }, nonce)
        return { send, nonce, intent }
      }),
    )
  }
  const clientAt = (blockNumber: number) =>
    ({
      ...client,
      readContract: (args: Parameters<PublicClient["readContract"]>[0]) =>
        client.readContract({ ...args, blockNumber: BigInt(blockNumber) } as never),
    } as PublicClient)

  return {
    store,
    now: session.page.now,
    mintAttemptId: () => crypto.randomUUID(),
    activeSince: session.page.activeSince.get(),
    session: WALLET_LIFE,
    operations: session.operations,

    verify: (rotation) =>
      verifyPersistedRotation(client, rotation, tuple, {
        derive: (set) =>
          wallet.deriveAccountAddress(
            keys.secretKey,
            set.map((key) => `${key.qx.slice(2)}${key.qy.slice(2)}`),
          ),
        publicKey: deriveStealthKey(keys.secretKey).publicKey,
      }),
    fundability: async (rotation) =>
      readRotationFundability(client, {
        rotation: await rotationIntent(rotation),
        expectedKeys: rotation.expectedKeys,
        builtOver: rotation.builtOver,
        add: rotation.add,
        implementation: rotation.implementation,
        sipaFactory: sipaFactoryOf(tuple.generation, OxideSipaIntent.AddPasskey),
        metadataRegistry: tuple.metadataRegistry,
      }),
    route: async (rotation) => {
      try {
        const plan = (await store.get(owner))?.plan
        const live = await liveFunding(BigInt(plan?.proverTip ?? 0))
        const funding = sweepFunding(live, plan?.fundingAmount)
        if (funding === undefined) return "route"
        const operation = await reads.buildBackupSweep(
          client,
          await rotationIntent(rotation),
          rotation.signature,
          tuple,
        )
        await simulateSweep(reads, client, tuple, {
          operation,
          owner,
          sipa: rotation.sipa,
          funding,
        })
        return "ok"
      } catch (err) {
        if (backupSweepRefused(err)) return "route"
        throw err
      }
    },

    l1: {
      settledBlock,
      isSettled: async ({ blockNumber, blockHash }) => {
        const [at, head] = await Promise.all([
          client.getBlock({ blockNumber: BigInt(blockNumber) }),
          client.getBlockNumber(),
        ])
        return at.hash === blockHash && settledBlockNumber(head) >= BigInt(blockNumber)
      },
      txBlock: async (hash) => {
        const receipt = await client.getTransactionReceipt({ hash }).catch((err) => {
          if (err instanceof TransactionReceiptNotFoundError) return undefined
          throw err
        })
        return receipt && { blockNumber: Number(receipt.blockNumber), blockHash: receipt.blockHash }
      },
      sipaBalance: async (sipa, at) =>
        readTokenBalanceAt(
          client,
          tuple.token,
          sipa,
          at === "latest" ? at : BigInt((at ?? (await settledBlock())).number),
        ),
      sweep: async (sipa, fromBlock) => {
        const sweep = (await observeDeposit(sipa, fromBlock)).sweeps[0]
        if (!sweep) return undefined
        return {
          index: sweep.index.toString(),
          blockNumber: Number(sweep.blockNumber),
          blockHash: sweep.blockHash,
          credited: sweep.amount,
        }
      },
      recovery: async (sipa, fromBlock) =>
        (await observeDeposit(sipa, fromBlock)).recoveries.at(-1)?.txHash,
      releaseSettled: (withdrawalId, at) =>
        isWithdrawalSpent(clientAt(at.number), tuple.portal, withdrawalId as Hex),
    },
    node: walletOutcomeNode(wallet),
    tracker: {
      row: async (localId) => {
        await session.withdrawals.ready
        const row = await session.withdrawals.get(localId)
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
        await session.withdrawals.ready
        await stampWithdrawal(session, localId, txHash)
      },
    },

    prepare: async (record) => {
      const envelopeHex = record.backup.envelopeHex
      if (!envelopeHex) {
        throw new WalletError(
          "backupPasskey.recordStripped",
          "the backup's envelope has left the record",
        )
      }
      const identity = session.identity.get().value
      if (!identity) throw new WalletError("wallet.notReady", "no wallet identity")
      const add: BackupPasskeyAdd = {
        pubkey: pubkeyToR1KeyArg(record.backup.pubkeyHex),
        credentialId: bytesToHex(front.credentialIdBytes(record.backup.credentialId)),
        envelope: `0x${envelopeHex}`,
      }
      const recipient = await twoKeyAddress(wallet, rootKey, record.backup.pubkeyHex)
      const [prepared, funding, takesMs, balances, head, links] = await Promise.all([
        reads.prepareBackupRotation(client, {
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
        liveFunding(0n),
        readBackupAddTakesMs(session.burnDurations, session.page, wallet.node),
        readMoveBalances(
          chain,
          spendShapes(
            wallet,
            keys.account.getAddress(),
            (token) => reads.getOxideToken(wallet, contractService, token),
            reads.readSpendShape,
          ),
        ),
        client.getBlockNumber(),
        linksOf(keys.account.getAddress().toString()).then(({ open }) => open),
      ])
      const { rotation } = prepared
      const moves = preauthorizedTransfers({
        pay: { token: l2Token, amount: funding.amount },
        holdings: balances,
        refunds: links.map((row) => ({ token: l2Token, amount: row.amountAtomic })),
      }).length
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
          deposited: depositedAmount(funding, funding.amount).toString(),
          credited: funding.credited.toString(),
          approvals: payApprovals(links.length + moves),
          refunds: links.length,
          moves,
          takesMs,
        },
        fromBlock: Number(head),
      }
    },
    fundable: () =>
      within(
        Promise.all([
          reads
            .getOxideToken(wallet, contractService, l2Token)
            .then((oxide) => reads.readSpendShape(wallet, oxide, keys.account.getAddress())),
          moveCap(chain, l2Token),
        ]).then(([shape, cap]) => {
          const deposits = unreadDeposits(shape)
          return (amount: bigint) => fundingFits(amount, cap, shape, deposits).kind === "fits"
        }),
        "fundable",
        { ms: FIT_ANSWER_WITHIN_MS },
      ),
    sign: async (prepared) => {
      const passkey = await oxideAccountPasskey(keys.authProvider)
      if (!passkey) throw new WalletError("invariant", "the session key is not a passkey")
      const recipient = await twoKeyAddress(wallet, rootKey, addPubkeyHex(prepared.add))
      return signAccountUserOp(
        { client, passkey },
        { intent: prepared.intent, userOpHash: userOpHash(prepared) },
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
    publish: async (record, rotation) =>
      publishRotationAddress({ ...(await depositInput(record)), owner, rotation }),
    strandedDeposit: async (record) => {
      const { sipaAddress } = await reads.seedRotationDeposit(await depositInput(record))
      return reads
        .readStrandedToken(session, sipaAddress, tuple.token, wallet.networkId)
        .catch((err: unknown) => {
          if (err instanceof WalletError && err.code === "recovery.depositEmpty") throw err
          throw new WalletError("recovery.depositUnread", undefined, { cause: err })
        })
    },
    republish: async (record) => {
      await republishRotationAddress(session, owner, record, async () =>
        Number(await wallet.node.getBlockNumber()),
      )
    },
    fund: async (record, funding, onTxHash) => {
      const plan = record.plan
      const sipa = record.rotation?.sipa
      if (!plan || !sipa)
        throw new WalletError("backupPasskey.changeUnsigned", "nothing signed to fund")
      const amount = BigInt(plan.fundingAmount)
      const proverTip = BigInt(plan.proverTip ?? 0)
      const tokenService = await sponsoredTokenService(session.page, keys.account, l2Token)
      const [token, unit, sponsor, deployment, withdrawalFee] = await Promise.all([
        tokenService.fetchTokenInformation(),
        tokenMetadata({ chain }, bridgeUnderlying(envTuple) as Address),
        sponsorDeps.session.page.sponsors.context(sponsorDeps, RAIL_REGISTERED),
        currentDeployment(envTuple, "plain"),
        withdrawalExecutorFee(chain, envTuple, "plain"),
      ])
      const planned = await bestEffort("balance.unread", plannedMoves(amount))
      const moves =
        (planned &&
          (await bestEffort(
            "backupPasskey.moveIntentUnbuilt",
            moveIntents(planned, plan.address, sponsor.fpcAddress),
          ))) ??
        []
      let preauth: Omit<MovePreauth, "funding"> | undefined
      const onAuthorized = async (first: PreauthorizedIntents & { witness: AuthWitness }) => {
        const batches = [first]
        const user = keys.account.getAddress()
        const chainInfo = await chainInfoFields(wallet)
        for (let at = INTENTS_PER_SIGNATURE - 1; at < moves.length; at += INTENTS_PER_SIGNATURE) {
          const intents = moves.slice(at, at + INTENTS_PER_SIGNATURE).map((m) => m.intent)
          const witness = await bestEffort(
            "backupPasskey.moveIntentUnbuilt",
            signIntents(keys.account.getAuthProvider(), user, chainInfo, intents),
          )
          if (!witness) break
          batches.push({ intents, witness })
        }
        const sends = moves.flatMap(({ send, nonce }, i) =>
          signatureOf(i) < batches.length
            ? [
                {
                  ...("link" in send
                    ? { link: send.link }
                    : { token: send.token, amount: send.amount.toString() }),
                  nonce: nonce.toString(),
                  batch: signatureOf(i),
                },
              ]
            : [],
        )
        preauth = {
          batches: batches.map((b) => ({
            intents: b.intents.map((i) => i.toString()),
            witness: b.witness.toString(),
          })),
          sends,
          ...(sends.length > 0 && sends.length === moves.length && { complete: true as const }),
        }
      }
      const { result } = await runOperation(
        session,
        flowCancelled(session.page.platform),
        {
          operationId: funding.operationId,
          flow: "withdraw",
          summary: fundingSummary(amount),
        },
        (op) =>
          runBurn({
            op,
            session,
            localId: funding.localId,
            record: {
              intent: "backup",
              recipient: sipa,
              recipientProvenance: "saved-recipient",
              amount: formatUnits(amount, token.decimals),
              rawAmount: amount.toString(),
              relayerTip: WITHDRAW_RELAYER_TIP.toString(),
              withdrawalFee: withdrawalFee.toString(),
              ...(proverTip ? { proverTip: proverTip.toString() } : {}),
              tokenSymbol: unit.symbol,
              tokenDecimals: token.decimals,
              phase: "submitting",
              startTime: session.page.now(),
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
                  withdrawal: withdrawalOptions(chain.l1Client(), envTuple),
                  proverTip,
                  operationId: op.operationId,
                  onTxHash: (hash, meta) =>
                    onTxHash(hash, meta, preauth?.sends.length ? preauth : undefined),
                  alsoAuthorize: moves.slice(0, INTENTS_PER_SIGNATURE - 1).map((m) => m.intent),
                  onAuthorized,
                },
              ),
          }),
      )
      if (!result) return
      noteSponsoredMine(sponsorDeps, sponsor)
    },
    reroot: (record, checkpoint) =>
      rerootToPasskeySet(
        rerootDeps({
          session,
          wallet,
          secretKey: keys.secretKey,
          oneKeyAddress: keys.account.getAddress().toString(),
          root: { credentialId, pubkeyHex: rootPubkeyHex },
          switchAccount: input.switchAccount ?? (() => {}),
        }),
        record,
        checkpoint,
      ),
    move: {
      tokens: () => backupMoveTokens(chain),
      shape: async (token) => {
        const { source } = await signedChange()
        return reads.readSpendShape(
          wallet,
          await reads.getOxideToken(wallet, contractService, token),
          (await oneKeyAccount(source)).getAddress(),
        )
      },
      deposits: async (_token, shape) => unreadDeposits(shape),
      cap: (token) => moveCap(chain, token),
      usesLeft: async () => true,
      send: async ({ token, amount }, attempt) => {
        const { signal, auth } = attempt
        sending = signal
        try {
          const { source, destination } = await signedChange()
          const acting = await oneKeyAccount(source)
          const [tokenService, sponsor] = await Promise.all([
            sponsoredTokenService(session.page, acting, token),
            sponsorDeps.session.page.sponsors.context(
              { ...sponsorDeps, account: acting },
              RAIL_REGISTERED,
            ),
          ])
          await runMoveSend(
            session,
            flowCancelled(session.page.platform),
            wallet.node,
            attempt,
            moveSummary(await moveValue(chain, token, BigInt(amount))),
            (onTxHash) =>
              tokenService.sendTokenSponsored(destination, amount, sponsor, {
                userAccount: acting,
                useRawAmount: true,
                operationId: attempt.operationId,
                onTxHash,
                ...(auth && covering(auth)),
              }),
          )
          session.oweFpcRefuel({ address: sponsor.fpcAddress, artifact: sponsor.fpcArtifact })
        } catch (err) {
          throw moveSendFailure(err, !!auth)
        } finally {
          sending = undefined
        }
      },
      links: async () => {
        const { open, claimed } = await linksOf((await signedChange()).source)
        const unsettled = await Promise.all(
          claimed.map(async (link) => {
            const fragment = fragmentOf(link)
            const spend =
              fragment &&
              (await reads.linkRefundable({ session, wallet, contractService }, link, fragment))
            return spend && spend !== "spent" ? fragment : null
          }),
        )
        return [...open.map(fragmentOf), ...unsettled].filter((f): f is string => !!f)
      },
      refundable: async (fragment) =>
        reads.linkRefundable(
          { session, wallet, contractService },
          await reads.creatorLinkFor(session, fragment),
          fragment,
        ),
      refund: async (fragment, attempt) => {
        const { signal, auth } = attempt
        sending = signal
        try {
          await reads.recoverSponsoredLink(
            await linkDeps(),
            fragment,
            undefined,
            attempt.onTxHash,
            auth && covering(auth),
            {
              operationId: attempt.operationId,
              background: !attempt.prompt,
              begun: () => attempt.claim(),
            },
          )
        } catch (err) {
          throw moveSendFailure(err, !!auth)
        } finally {
          sending = undefined
        }
      },
      declined: front.declined,
    },
  }
}

function simulateSweep(
  reads: Pick<BackupFlowReads, "simulateBackupSweep">,
  client: PublicClient,
  tuple: BackupRotationTuple,
  args: {
    operation: Awaited<ReturnType<typeof buildBackupSweep>>
    owner: Address
    sipa: Address
    funding: bigint
  },
) {
  return reads.simulateBackupSweep(client, {
    operation: args.operation,
    executor: tuple.operationExecutor,
    sender: args.owner,
    sipa: args.sipa,
    token: tuple.token,
    funding: args.funding,
  })
}

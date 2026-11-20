/**
 * The Long shot client: one game, rebuilt from its link, read and played from this wallet's PXE. Every method reads or
 * writes the chain. The game is never deployed: its address follows from the link's class and keys, and the link's
 * secret is the game's own account secret, so this PXE holds the game as an account and syncs its notes.
 *
 * It runs the doubler's rails: every send rides a ClaimFPC sponsor batch paid from the main account's subscription,
 * every batch that moves tokens is TEE-attested, and bets are placed from a fresh bet account per bet (see
 * longShotBets.ts), funded from the main account in the same batch, so a link holder sees only the bet account. A win
 * pays the bet account, or the main account when this wallet settles its own win, and `sweep` moves bet accounts'
 * funds home. The doubler client keeps its batch helpers private, so this module holds its own copies of them.
 */
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import { computeAuthWitMessageHash } from "@aztec-labs/aztec.js/authorization"
import { Contract, type ContractFunctionInteraction } from "@aztec-labs/aztec.js/contracts"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { BlockNumber } from "@aztec-labs/foundation/branded-types"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import {
  type ContractInstanceWithAddress,
  getContractClassFromArtifact,
  getContractInstanceFromInstantiationParams,
} from "@aztec-labs/stdlib/contract"
import { deriveKeys } from "@aztec-labs/stdlib/keys"
import { NoteStatus } from "@aztec-labs/stdlib/note"
import { MerkleTreeId } from "@aztec-labs/stdlib/trees"
import type { ExecutionPayload } from "@aztec-labs/stdlib/tx"
import type { ChainInfo } from "@aztec-labs/entrypoints/interfaces"
import { TRANSFER_META_LEN } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import {
  type ContractService,
  DEFAULT_CONTRACTS,
  ensureContractRegisteredInPXE,
  getHardcodedArtifact,
} from "@obsidion/contracts"
import type { RegisteredTeeSigner } from "@oxide/oxide-client/types.js"
import type { ObsidionWallet } from "../../obsidion/ObsidionWallet.js"
import type { ObsidionAccount } from "../../obsidion/alpha/account/ObsidionAccount.js"
import type { Operation, SpendMetadataResolver } from "../../oxide/index.js"
import {
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
  claimFpcSponsoredFee,
  MAX_SPONSORED_CALLS,
} from "../../feePaymentMethod/index.js"
import {
  authorizeSponsoredBatch,
  chainInfoFields,
  type ClaimSponsorContext,
  contractClassWitness,
  linkChainInfo,
  registerSponsorFpc,
} from "../claimFpc/claimSponsor.js"
import { sponsoredAccounts } from "../claimFpc/sponsoredAccounts.js"
import { keyedSpendMetadata } from "../doubler/doublerBets.js"
import {
  DRAND_EVMNET_GENESIS,
  roundPublishedAt,
  SETTLE_DELAY,
  targetRound,
} from "../doubler/doublerGame.js"
import { computeSettleWitness, fetchBeacon } from "../doubler/drandWitness.js"
import {
  encodeLinkFragment,
  LinkKind,
  linkAnnounceInteraction,
  linkSecret,
  randomLinkKey,
} from "../paylink/link/linkLocator.js"
import { assertLinkChain } from "../paylink/link/paylinkInlineCodec.js"
import {
  buildSponsoredTeeOperation,
  type SponsoredTeeOperationArgs,
} from "../tee/sponsoredTeeOperation.js"
import { buildTokenOperationCall } from "../tee/tokenOperationCall.js"
import { TokenService } from "../token/TokenService.js"
import { buildTransferMetaForSend } from "../token/transferMeta.js"
import {
  BET_PLAY,
  BET_STAKE,
  BET_SWEEP,
  deriveLongShotBetAccount,
  type LongShotBetAccount,
} from "./longShotBets.js"
import {
  assertBet,
  assertTreasuryWithdrawal,
  betHistory,
  betMarkerNullifier,
  decodeBetResult,
  decodeConfig,
  decodeGame,
  drawFromSignature,
  gameNoteFields,
  potAfterSettle,
  type RawConfig,
  type RawGame,
  wins,
} from "./longShotGame.js"
import { encodeLongShotLocatorPayload } from "./longShotLinkCodec.js"
import type {
  CreatedLongShotGame,
  LongShotClient,
  LongShotConfig,
  LongShotGame,
  LongShotGameParams,
  LongShotLink,
  LongShotPastBet,
  LongShotPlayOptions,
  LongShotResult,
  LongShotSendOptions,
  PendingLongShot,
} from "./types.js"

/**
 * What a Long shot client runs on, the same context the doubler client takes: the wallet and its contract service,
 * the main account and its master secret, the ClaimFPC rail and the TEE signer.
 */
export interface LongShotDeps {
  wallet: ObsidionWallet
  contractService: ContractService
  /** Funds every bet, pays every batch from its ClaimFPC subscription, and receives every sweep. */
  account: ObsidionAccount
  /** The main account's master secret. Bet accounts derive from it, so a restored wallet finds them again. */
  masterSecret: Fr
  /** The rail every batch rides: the wallet's open `registered` rail. */
  sponsor: ClaimSponsorContext
  /** Oxide's TEE signer, for every batch that moves tokens. */
  teeSigner: RegisteredTeeSigner
}

/** What reading a game takes: the wallet and its contract service. A visitor has these and no account. */
export type LongShotReadDeps = Pick<LongShotDeps, "wallet" | "contractService">

/** Where a bet landed: the block whose nullifier range holds its marker, and that block's time. */
interface BetBlock {
  block: number
  timestamp: bigint
}

/**
 * The link's game, refusing a class or rollup the link was not made for. `register` puts it in this PXE as an
 * account, so it syncs the game's notes.
 */
async function gameOf(
  deps: LongShotReadDeps,
  link: LongShotLink,
): Promise<{ instance: ContractInstanceWithAddress; game: Contract; register(): Promise<void> }> {
  const classId = link.classId.toString()
  const artifact = await deps.contractService
    .getArtifactForClass(classId, DEFAULT_CONTRACTS.longShot)
    .catch(async (error: unknown) => {
      if (
        (await deps.contractService.getKnownClassIds(DEFAULT_CONTRACTS.longShot)).includes(classId)
      ) {
        throw error
      }
      throw new WalletError("longShot.unknownClass", classId)
    })
  const instance = await getContractInstanceFromInstantiationParams(artifact, {
    salt: new Fr(0n),
    publicKeys: (await deriveKeys(link.secret)).publicKeys,
  })
  if (!instance.currentContractClassId.equals(link.classId)) {
    throw new WalletError("longShot.unknownClass", classId)
  }
  assertLinkChain(link, await linkChainInfo(deps.wallet))
  return {
    instance,
    game: Contract.at(instance.address, artifact, deps.wallet),
    register: async () => {
      await deps.contractService.registerUserAccount(
        instance,
        link.secret,
        DEFAULT_CONTRACTS.longShot,
        deps.wallet.pxe,
      )
      // The game tags its own Game and Config notes, so it is its own sender.
      await deps.wallet.registerSender(instance.address)
    },
  }
}

/** The token at `address`, registered in this PXE with its immutables stored. */
async function tokenAt(deps: LongShotReadDeps, address: AztecAddress): Promise<Contract> {
  const { wallet, contractService } = deps
  const artifact = await contractService.getArtifactForContract(
    DEFAULT_CONTRACTS.oxideToken,
    address,
  )
  await ensureContractRegisteredInPXE(wallet.pxe, wallet.node, address, () =>
    Promise.resolve(artifact),
  )
  await TokenService.ensureImmutablesStored(wallet, contractService, address)
  return Contract.at(address, artifact, wallet)
}

/** The meta a contract's own transfer carries: none. */
function noTransferMeta(): Fr[] {
  return new Array<Fr>(TRANSFER_META_LEN).fill(Fr.ZERO)
}

function intentFor(
  caller: AztecAddress,
  action: ContractFunctionInteraction,
  chainInfo: ChainInfo,
): Promise<Fr> {
  return computeAuthWitMessageHash({ caller, action }, chainInfo)
}

/** Builds and sends a TEE-attested batch the main account pays for. */
async function sendTeeBatch(
  deps: LongShotDeps,
  token: Contract,
  args: Pick<
    SponsoredTeeOperationArgs,
    | "operations"
    | "operationClassWitnesses"
    | "resolveSpendMetadata"
    | "resolveDepositSpendMetadata"
    | "accountCall"
    | "intentHashes"
    | "combinedAuthWitness"
    | "teeUnsignedInteractions"
  >,
  scopes: AztecAddress[],
  options: LongShotSendOptions | undefined,
): Promise<string> {
  const { wallet, sponsor } = deps
  const main = deps.account.getAddress()
  const paying = sponsoredAccounts(sponsor, main)
  const op = await buildSponsoredTeeOperation(
    { wallet, node: wallet.node as never, operationId: options?.operationId },
    {
      fpcAddress: sponsor.fpcAddress,
      fpcArtifact: await registerSponsorFpc(wallet, sponsor),
      railId: sponsor.railId,
      policy: sponsor.policy,
      ...paying.args,
      tokenContract: token,
      signer: deps.teeSigner,
      buildOperationCall: (operation, capsules) =>
        operation.kind === "outerCall"
          ? operation.interaction.with({ capsules })
          : buildTokenOperationCall(token, operation, capsules),
      gate: sponsor.subscribe?.gate,
      ...args,
    },
  )
  return txHashOf(
    await wallet.sendTx(op.payload, {
      from: NO_FROM,
      sendMessagesAs: main,
      additionalScopes: [...paying.scopes, ...scopes, ...op.sendOpts.additionalScopes],
      finalize: op.sendOpts.finalize,
      fee: op.sendOpts.fee,
      operationId: options?.operationId,
      onTxHash: options?.onTxHash,
    }),
  )
}

/** Each nullified note's metadata from the resolver of its owner. */
function resolverByOwner(owners: [AztecAddress, SpendMetadataResolver][]): SpendMetadataResolver {
  return async (nullified) => {
    const owned = owners.find(([owner]) => owner.equals(nullified.owner))
    if (!owned) {
      throw new WalletError("invariant", `the batch spends a note of ${nullified.owner.toString()}`)
    }
    return owned[1](nullified)
  }
}

function txHashOf(sent: unknown): string {
  const txHash = (
    sent as { receipt?: { txHash?: { toString(): string } } }
  ).receipt?.txHash?.toString()
  if (!txHash) throw new WalletError("invariant", "a sponsored batch returned no tx hash")
  return txHash
}

/**
 * A link's game. Reads (`game`, `config`, `pending`, `history`) need only `deps`, so a visitor with no account sees
 * the game. Every send and this wallet's own bets need `signer`, resolved on the first call that does: `play`,
 * `settle` and `sweep` refuse without it, and `pending` reads no bet as this wallet's.
 */
export async function createLongShotClient(
  deps: LongShotReadDeps,
  link: LongShotLink,
  signer?: () => Promise<LongShotDeps>,
): Promise<LongShotClient> {
  const { wallet } = deps
  const { instance, game: longShot, register } = await gameOf(deps, link)
  await register()
  const gameAddress = instance.address
  const bets = new Map<string, Promise<LongShotBetAccount>>()
  let signed: Promise<LongShotDeps> | undefined
  let configRead: Promise<LongShotConfig> | undefined
  let tokenRead: Promise<Contract> | undefined

  /** The account's deps, resolved once; a failed resolve is tried again. */
  const signing = (): Promise<LongShotDeps> => {
    if (!signer) {
      return Promise.reject(new WalletError("wallet.notReady", "a Long shot send needs an account"))
    }
    signed ??= signer()
    signed.catch(() => (signed = undefined))
    return signed
  }

  const betKey = (bet: bigint, pot: bigint, stake: bigint, prize: bigint) =>
    `${bet}:${pot}:${stake}:${prize}`

  const betAccount = (
    bet: bigint,
    pot: bigint,
    stake: bigint,
    prize: bigint,
  ): Promise<LongShotBetAccount> => {
    const key = betKey(bet, pot, stake, prize)
    let known = bets.get(key)
    if (!known) {
      known = Promise.all([signing(), readConfig()]).then(([signedDeps, { token }]) =>
        deriveLongShotBetAccount(signedDeps, signedDeps.masterSecret, bet, {
          owner: signedDeps.account.getAddress(),
          game: gameAddress,
          token,
          pot,
          stake,
          prize,
        }),
      )
      bets.set(key, known)
      known.catch(() => bets.delete(key))
    }
    return known
  }

  /** Memoizes `load`; a failed load is tried again on the next call. */
  const once = <T>(load: () => Promise<T>): (() => Promise<T>) => {
    let loaded: Promise<T> | undefined
    return () => {
      loaded ??= load()
      loaded.catch(() => (loaded = undefined))
      return loaded
    }
  }
  const classWitness = once(() => contractClassWitness(instance))
  const gameSpend = once(() => keyedSpendMetadata(link.secret, instance))
  const resolvers = once(async () => {
    const { account } = await signing()
    const [spend, deposit] = await Promise.all([
      account.makeSpendMetadataResolver(),
      account.makeDepositSpendMetadataResolver(),
    ])
    return { spend, deposit }
  })

  const prepared = new Map<string, Promise<{ playCall: ContractFunctionInteraction }>>()

  /** A bet, ready to send: its bet account registered, and its `play` and stake approvals stored. */
  const prepareBet = (
    bet: bigint,
    pot: bigint,
    stake: bigint,
    prize: bigint,
  ): Promise<{ playCall: ContractFunctionInteraction }> => {
    const key = betKey(bet, pot, stake, prize)
    let known = prepared.get(key)
    if (!known) {
      known = (async () => {
        const [account, token, { sponsor }] = await Promise.all([
          betAccount(bet, pot, stake, prize),
          tokenContract(),
          signing(),
        ])
        // The bet account approves `play` and the stake inside it from its hints; only the funding needs a signature.
        const [transferNonce, playNonce] = [Fr.random(), Fr.random()]
        const noMeta = noTransferMeta()
        const playCall = longShot.methods.play!(
          account.address,
          pot,
          stake,
          prize,
          transferNonce,
          playNonce,
        )
        const stakeCall = token.methods.transfer!(
          account.address,
          gameAddress,
          stake,
          noMeta,
          transferNonce,
        )
        await account.register()
        await account.approve(playCall, {
          kind: BET_PLAY,
          caller: sponsor.fpcAddress,
          amount: 0n,
          meta: noMeta,
          nonce: playNonce,
          transferNonce,
        })
        await account.approve(stakeCall, {
          kind: BET_STAKE,
          caller: gameAddress,
          amount: stake,
          meta: noMeta,
          nonce: transferNonce,
          transferNonce: Fr.ZERO,
        })
        return { playCall }
      })()
      prepared.set(key, known)
      known.catch(() => prepared.delete(key))
    }
    return known
  }

  const readGame = async (): Promise<LongShotGame> => {
    const { result } = await longShot.methods.get_game!().simulate({
      from: NO_FROM,
      additionalScopes: [gameAddress],
    })
    return decodeGame(result as RawGame)
  }

  // The Config note never changes, so one read serves the client's life; a failed read is tried again.
  const readConfig = (): Promise<LongShotConfig> => {
    configRead ??= longShot.methods.get_config!()
      .simulate({ from: NO_FROM, additionalScopes: [gameAddress] })
      .then(({ result }) => decodeConfig(result as RawConfig))
    configRead.catch(() => (configRead = undefined))
    return configRead
  }

  const tokenContract = (): Promise<Contract> => {
    tokenRead ??= readConfig().then(({ token }) => tokenAt(deps, token))
    tokenRead.catch(() => (tokenRead = undefined))
    return tokenRead
  }

  /** The block holding bet `bet`: one nullifier lookup and one header read. */
  const findBet = async (bet: bigint): Promise<BetBlock | undefined> => {
    const [leaf] = await wallet.node.findLeavesIndexes("latest", MerkleTreeId.NULLIFIER_TREE, [
      await betMarkerNullifier(gameAddress, bet),
    ])
    if (leaf?.data === undefined) return undefined
    const header = (await wallet.node.getBlockData(BlockNumber(Number(leaf.l2BlockNumber))))?.header
    if (!header) return undefined
    return { block: Number(leaf.l2BlockNumber), timestamp: header.globalVariables.timestamp }
  }

  /** Sends a batch that moves no tokens, so no TEE signs it: the main account pays, nothing else authorizes. */
  const sendPlainBatch = async (
    interaction: ContractFunctionInteraction,
    scopes: AztecAddress[],
    options: LongShotSendOptions | undefined,
  ): Promise<string> => {
    const { sponsor, account } = await signing()
    const main = account.getAddress()
    const paying = sponsoredAccounts(sponsor, main)
    const innerCalls = (await interaction.request()).calls
    const common = {
      fpcAddress: sponsor.fpcAddress,
      fpcArtifact: await registerSponsorFpc(wallet, sponsor),
      railId: sponsor.railId,
      policy: sponsor.policy,
      ...paying.args,
      innerCalls,
      classWitnesses: [await classWitness()],
    }
    const payload: ExecutionPayload = sponsor.subscribe
      ? await buildClaimSubscribePayload({ ...common, gate: sponsor.subscribe.gate })
      : await buildClaimSponsorPayload(common)
    return txHashOf(
      await wallet.sendTx(payload, {
        from: NO_FROM,
        sendMessagesAs: main,
        additionalScopes: [...paying.scopes, ...scopes],
        fee: claimFpcSponsoredFee(sponsor.policy, innerCalls),
        operationId: options?.operationId,
        onTxHash: options?.onTxHash,
      }),
    )
  }

  const pending = async (): Promise<PendingLongShot | undefined> => {
    const [game, config] = await Promise.all([readGame(), readConfig()])
    if (game.stake === 0n) return undefined
    const [account, found] = await Promise.all([
      signer ? betAccount(game.bets, game.pot, game.stake, game.prize) : undefined,
      findBet(game.bets),
    ])
    return {
      bet: game.bets,
      pot: game.pot,
      stake: game.stake,
      prize: game.prize,
      mine: account !== undefined && game.player.equals(account.address),
      ...(found && {
        betBlock: found.block,
        betTimestamp: Number(found.timestamp),
        targetRound: targetRound(config, found.timestamp),
      }),
    }
  }

  /**
   * The pending bet's settlement once its round is out: whether the player won, the pot it leaves, and the call,
   * which pays a win to `payTo` when the player approved that, else to the bet account.
   */
  const settlement = async (before: LongShotGame) => {
    const config = await readConfig()
    const found = await findBet(before.bets)
    if (!found) throw new WalletError("longShot.betNotFound", `bet ${before.bets}`)
    const round = targetRound(config, found.timestamp)
    const publishedAt = roundPublishedAt(config.drandGenesis, round)
    if (BigInt(Math.floor(Date.now() / 1000)) < publishedAt) {
      throw new WalletError("longShot.roundNotOut", `round ${round} is out at ${publishedAt}`)
    }
    const witness = computeSettleWitness(await fetchBeacon(round))
    if (witness.round !== round) {
      throw new WalletError("invariant", `got round ${witness.round}, the bet needs ${round}`)
    }
    const won = wins(
      await drawFromSignature(witness.sigX, witness.sigY),
      before.prize,
      before.stake,
    )
    return {
      won,
      potAfter: potAfterSettle(before, config, won),
      call: (payTo?: { address: AztecAddress; nonce: Fr }) =>
        longShot.methods.settle!(
          found.block,
          round,
          witness.sigX,
          witness.sigY,
          witness.c,
          witness.cInv,
          witness.sIdx,
          payTo?.address ?? AztecAddress.ZERO,
          payTo?.nonce ?? Fr.ZERO,
        ),
    }
  }

  const play = async (
    expectedPot: bigint,
    stake: bigint,
    prize: bigint,
    options?: LongShotPlayOptions,
  ): Promise<{ txHash: string; bet: bigint }> => {
    const game = await readGame()
    // A bet nobody settled yet (a loss, or a win its player has not claimed) settles first, inside this batch.
    const prior = game.stake === 0n ? undefined : await settlement(game)
    const pot = prior ? prior.potAfter : game.pot
    if (pot !== expectedPot) {
      throw new WalletError("longShot.potMoved", `pot ${pot}, expected ${expectedPot}`)
    }
    // A game that reads its rounds off another clock, or settles too soon after a bet, can lock a
    // stake for good or leak the result before the bet lands: never stake into one.
    const config = await readConfig()
    if (config.drandGenesis !== DRAND_EVMNET_GENESIS || config.settleDelay < SETTLE_DELAY) {
      throw new WalletError(
        "longShot.unsafeGame",
        `genesis ${config.drandGenesis}, settle delay ${config.settleDelay}`,
      )
    }
    assertBet(config, expectedPot, stake, prize)
    const bet = prior ? game.bets + 1n : game.bets
    // Started before the passkey prompt and awaited after it: on a prepared bet it is already done.
    // Held as its outcome, so a failure meanwhile is not unhandled; it is thrown where the bet needs it.
    const ready = prepareBet(bet, expectedPot, stake, prize).then(
      (done) => ({ done }),
      (error: unknown) => ({ error }),
    )
    const signedDeps = await signing()
    const { contractService, account, sponsor } = signedDeps
    const main = account.getAddress()
    const [betAddress, token, chainInfo] = await Promise.all([
      betAccount(bet, expectedPot, stake, prize),
      tokenContract(),
      chainInfoFields(wallet),
    ])
    const fund: Operation = {
      kind: "transfer",
      from: main,
      to: betAddress.address,
      amount: stake,
      authwitNonce: Fr.random(),
      meta: buildTransferMetaForSend({}),
    }
    const fundIntent = await intentFor(
      sponsor.fpcAddress,
      buildTokenOperationCall(token, fund, []),
      chainInfo,
    )
    // The passkey prompt first: it has to land inside the click's user-activation window.
    const authorized = await authorizeSponsoredBatch(
      wallet,
      contractService,
      sponsor,
      main,
      account.getAuthProvider(),
      [fundIntent],
      chainInfo,
    )
    options?.onAuthorized?.()
    const outcome = await ready
    if ("error" in outcome) throw outcome.error
    const { playCall } = outcome.done
    const txHash = await sendTeeBatch(
      signedDeps,
      token,
      {
        operations: [
          fund,
          ...(prior
            ? [
                {
                  kind: "outerCall" as const,
                  interaction: prior.call(),
                  additionalScopes: [gameAddress],
                },
              ]
            : []),
          {
            kind: "outerCall",
            interaction: playCall,
            additionalScopes: [betAddress.address, gameAddress],
          },
        ],
        operationClassWitnesses: [
          undefined,
          ...(prior ? [await classWitness()] : []),
          await classWitness(),
        ],
        resolveSpendMetadata: resolverByOwner([
          [main, (await resolvers()).spend],
          [betAddress.address, await betAddress.makeSpendMetadataResolver()],
          // A settled win pays out of the game's notes.
          [gameAddress, await gameSpend()],
        ]),
        // The funding may consume the main account's unclaimed deposits.
        resolveDepositSpendMetadata: (await resolvers()).deposit,
        ...authorized,
      },
      [betAddress.address, gameAddress],
      options,
    )
    prepared.delete(betKey(bet, expectedPot, stake, prize))
    return { txHash, bet }
  }

  /** Readies a bet of `stake` for `prize` on `expectedPot`: its bet account registered and its approvals stored. */
  const prepare = async (expectedPot: bigint, stake: bigint, prize: bigint): Promise<void> => {
    const game = await readGame()
    const bet = game.stake === 0n ? game.bets : game.bets + 1n
    await Promise.all([classWitness(), gameSpend(), resolvers(), tokenContract()])
    await prepareBet(bet, expectedPot, stake, prize)
  }

  const settle = async (options?: LongShotSendOptions): Promise<LongShotResult> => {
    const [before, config] = await Promise.all([readGame(), readConfig()])
    if (before.stake === 0n) throw new WalletError("longShot.noBetPending")
    const { won, call } = await settlement(before)
    // Only a win moves tokens (the payout), and only a batch that moves tokens needs the TEE.
    if (!won) {
      await sendPlainBatch(call(), [gameAddress], options)
      return decodeBetResult(before, await readGame(), config.feeBps)
    }
    // This wallet's own win goes straight to the main account; anyone else's waits on its bet account for a sweep.
    const signedDeps = await signing()
    const account = await betAccount(before.bets, before.pot, before.stake, before.prize)
    const own = account.address.equals(before.player)
    const payTo = own ? { address: signedDeps.account.getAddress(), nonce: Fr.random() } : undefined
    if (payTo) {
      await account.register()
      await account.approvePayout(gameAddress, payTo.nonce)
    }
    const scopes = own ? [gameAddress, account.address] : [gameAddress]
    await sendTeeBatch(
      signedDeps,
      await tokenContract(),
      {
        operations: [{ kind: "outerCall", interaction: call(payTo), additionalScopes: scopes }],
        operationClassWitnesses: [await classWitness()],
        resolveSpendMetadata: resolverByOwner([[gameAddress, await gameSpend()]]),
      },
      scopes,
      options,
    )
    return decodeBetResult(before, await readGame(), config.feeBps)
  }

  /** Every state the game's notes kept, spent or not, in the order the game wrote them: by bets, then by position. */
  const gameStates = async (): Promise<LongShotGame[]> => {
    const storageSlot = longShot.artifact.storageLayout.game?.slot
    if (!storageSlot)
      throw new WalletError("invariant", "the Long shot artifact has no game storage")
    const notes = await wallet.getNotes({
      contractAddress: gameAddress,
      owner: gameAddress,
      storageSlot,
      status: NoteStatus.ACTIVE_OR_NULLIFIED,
      scopes: [gameAddress],
    })
    return notes
      .map((n) => ({ ...n, game: decodeGame(gameNoteFields(n.note.items)) }))
      .sort(
        (a, b) =>
          Number(a.game.bets - b.game.bets) ||
          a.l2BlockNumber - b.l2BlockNumber ||
          a.txIndexInBlock - b.txIndexInBlock ||
          a.noteIndexInTx - b.noteIndexInTx,
      )
      .map(({ game }) => game)
  }

  /** Whether this wallet placed bet `bet` of `stake` for `prize` against `pot` from `player`: never without a signer. */
  const isMine = async (
    bet: bigint,
    pot: bigint,
    stake: bigint,
    prize: bigint,
    player: AztecAddress,
  ) => signer !== undefined && (await betAccount(bet, pot, stake, prize)).address.equals(player)

  /** Every bet account this wallet placed a bet of this game from: each pending state the game's notes kept names one. */
  const placedBets = async (): Promise<LongShotBetAccount[]> => {
    const placed = await Promise.all(
      (
        await gameStates()
      ).map(async (game) => {
        if (game.stake === 0n) return undefined
        const account = await betAccount(game.bets, game.pot, game.stake, game.prize)
        return account.address.equals(game.player) ? account : undefined
      }),
    )
    return placed.filter((account) => account !== undefined)
  }

  const history = async (): Promise<LongShotPastBet[]> => {
    const [games, config] = await Promise.all([gameStates(), readConfig()])
    return Promise.all(
      betHistory(games, config.feeBps).map(async ({ player, ...past }) => ({
        ...past,
        mine: await isMine(past.bet, past.pot, past.stake, past.prize, player),
      })),
    )
  }

  // Each bet account takes one transfer, and `publish_da` takes the last call.
  const betsPerSweep = MAX_SPONSORED_CALLS - 1

  const sweep = async (options?: LongShotSendOptions): Promise<bigint> => {
    const signedDeps = await signing()
    const { sponsor } = signedDeps
    const main = signedDeps.account.getAddress()
    const token = await tokenContract()
    const funded: { account: LongShotBetAccount; amount: bigint }[] = []
    for (const account of await placedBets()) {
      if (funded.length === betsPerSweep) break
      await account.register()
      const { result } = await token.methods.balance_of!(account.address).simulate({
        from: account.address,
      })
      const amount = BigInt(result as bigint)
      if (amount > 0n) funded.push({ account, amount })
    }
    if (funded.length === 0) return 0n
    const transfers = await Promise.all(
      funded.map(async ({ account, amount }) => {
        const transfer = {
          kind: "transfer",
          from: account.address,
          to: main,
          amount,
          authwitNonce: Fr.random(),
          meta: buildTransferMetaForSend({}),
        } satisfies Operation
        await account.approve(buildTokenOperationCall(token, transfer, []), {
          kind: BET_SWEEP,
          caller: sponsor.fpcAddress,
          amount,
          meta: transfer.meta,
          nonce: transfer.authwitNonce,
          transferNonce: Fr.ZERO,
        })
        return transfer
      }),
    )
    await sendTeeBatch(
      signedDeps,
      token,
      {
        operations: transfers,
        operationClassWitnesses: transfers.map(() => undefined),
        resolveSpendMetadata: resolverByOwner(
          await Promise.all(
            funded.map(
              async ({ account }): Promise<[AztecAddress, SpendMetadataResolver]> => [
                account.address,
                await account.makeSpendMetadataResolver(),
              ],
            ),
          ),
        ),
      },
      funded.map(({ account }) => account.address),
      options,
    )
    return funded.reduce((sum, { amount }) => sum + amount, 0n)
  }

  const withdrawTreasury = async (
    amount: bigint,
    options?: LongShotSendOptions,
  ): Promise<string> => {
    const signedDeps = await signing()
    const { contractService, account, sponsor } = signedDeps
    const main = account.getAddress()
    const [game, config, token, chainInfo] = await Promise.all([
      readGame(),
      readConfig(),
      tokenContract(),
      chainInfoFields(wallet),
    ])
    assertTreasuryWithdrawal(config, game, main, amount)
    // Sponsored calls run with the FPC as msg_sender, so the admin authorizes it through the batch's intents.
    const call = longShot.methods.withdraw_treasury!(main, main, amount, Fr.random())
    // The passkey prompt first: it has to land inside the click's user-activation window.
    const authorized = await authorizeSponsoredBatch(
      wallet,
      contractService,
      sponsor,
      main,
      account.getAuthProvider(),
      [await intentFor(sponsor.fpcAddress, call, chainInfo)],
      chainInfo,
    )
    return sendTeeBatch(
      signedDeps,
      token,
      {
        operations: [{ kind: "outerCall", interaction: call, additionalScopes: [gameAddress] }],
        operationClassWitnesses: [await classWitness()],
        resolveSpendMetadata: resolverByOwner([[gameAddress, await gameSpend()]]),
        ...authorized,
      },
      [gameAddress],
      options,
    )
  }

  return {
    game: readGame,
    config: readConfig,
    pending,
    prepare,
    play,
    settle,
    sweep,
    withdrawTreasury,
    history,
  }
}

/** The class a new game runs: the LongShot artifact this wallet bundles, which no deployment profile names. */
export async function longShotClassId(): Promise<Fr> {
  const artifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.longShot)
  return (await getContractClassFromArtifact(artifact)).id
}

/**
 * Opens a new game funded from the main account's balance, under a fresh short link. One batch moves `treasury` into
 * the game, seeds its first pot, and announces the link. `save` keeps the game before the batch is sent, so a funded
 * game always has its creator's record of its seed.
 */
export async function createLongShotGame(
  deps: LongShotDeps,
  params: LongShotGameParams,
  save: (game: CreatedLongShotGame) => Promise<void>,
  options?: LongShotSendOptions,
): Promise<CreatedLongShotGame & { txHash: string }> {
  const { wallet, contractService, account, sponsor } = deps
  const main = account.getAddress()
  if (params.minStake <= 0n || params.seed < params.minStake || params.treasury < params.seed) {
    throw new WalletError(
      "longShot.invalidTerms",
      `seed ${params.seed}, minimum stake ${params.minStake}, treasury ${params.treasury}`,
    )
  }
  const tokenAddress = await contractService.getContractAddress(DEFAULT_CONTRACTS.oxideToken)
  if (!tokenAddress) throw new WalletError("invariant", "this deployment states no L2 token")
  const key = randomLinkKey()
  const link: LongShotLink = {
    secret: await linkSecret(LinkKind.LongShot, key.seed),
    classId: await longShotClassId(),
    ...(await linkChainInfo(wallet)),
    seed: key.seed,
  }
  const { instance, game, register } = await gameOf(deps, link)
  const [token, chainInfo] = await Promise.all([
    tokenAt(deps, tokenAddress),
    chainInfoFields(wallet),
  ])
  const fundNonce = Fr.random()
  const fundCall = token.methods.transfer!(
    main,
    instance.address,
    params.treasury,
    noTransferMeta(),
    fundNonce,
  )
  // The passkey prompt first: it has to land inside the click's user-activation window.
  const authorized = await authorizeSponsoredBatch(
    wallet,
    contractService,
    sponsor,
    main,
    account.getAuthProvider(),
    [await intentFor(instance.address, fundCall, chainInfo)],
    chainInfo,
  )
  await register()
  const announce = await linkAnnounceInteraction(
    wallet,
    contractService,
    LinkKind.LongShot,
    key,
    encodeLongShotLocatorPayload({
      classId: link.classId,
      chainId: link.chainId,
      rollupVersion: link.rollupVersion,
    }),
  )
  const created: CreatedLongShotGame = {
    link,
    game: instance.address,
    shortFragment: encodeLinkFragment(LinkKind.LongShot, key.seed),
  }
  const openCall = game.methods.open!(
    tokenAddress,
    main,
    params.seed,
    params.feeBps,
    params.minStake,
    DRAND_EVMNET_GENESIS,
    SETTLE_DELAY,
    main,
    params.treasury,
    fundNonce,
  )
  await save(created)
  const txHash = await sendTeeBatch(
    deps,
    token,
    {
      operations: [
        { kind: "outerCall", interaction: openCall, additionalScopes: [instance.address] },
      ],
      operationClassWitnesses: [await contractClassWitness(instance)],
      resolveSpendMetadata: resolverByOwner([[main, await account.makeSpendMetadataResolver()]]),
      // The treasury may consume the main account's unclaimed deposits.
      resolveDepositSpendMetadata: await account.makeDepositSpendMetadataResolver(),
      teeUnsignedInteractions: [announce],
      ...authorized,
    },
    [instance.address],
    options,
  )
  return { ...created, txHash }
}

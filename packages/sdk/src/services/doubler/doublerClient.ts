/**
 * The doubler client: one game, rebuilt from its link, read and played from this wallet's PXE. Every method reads or
 * writes the chain. The game is never deployed: its address follows from the link's class and keys, and the link's
 * secret is the game's own account secret, so this PXE holds the game as an account and syncs its notes.
 *
 * Every send rides a ClaimFPC sponsor batch paid from the main account's subscription. Bets are placed from a fresh
 * bet account per flip (see doublerBets.ts): the main account funds it and the bet account plays, in one batch, so a
 * link holder sees only the bet account. A win pays the bet account, and `sweep` moves it back to the main account.
 * The game's own notes, spent ones included, name every flip and so every bet account this wallet placed.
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
import { computeSiloedPrivateInitializationNullifier } from "@aztec-labs/stdlib/hash"
import { deriveKeys } from "@aztec-labs/stdlib/keys"
import { NoteStatus } from "@aztec-labs/stdlib/note"
import { MerkleTreeId } from "@aztec-labs/stdlib/trees"
import type { ExecutionPayload } from "@aztec-labs/stdlib/tx"
import { TRANSFER_META_LEN } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import {
  type ContractService,
  DEFAULT_CONTRACTS,
  ensureContractRegisteredInPXE,
  getHardcodedArtifact,
} from "@obsidion/contracts"
import type { RegisteredTeeSigner } from "@oxide/oxide-client/types.js"
import type { ChainInfo } from "@aztec-labs/entrypoints/interfaces"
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
  BET_WITHDRAW,
  type BetAccount,
  deriveBetAccount,
  keyedSpendMetadata,
} from "./doublerBets.js"
import {
  assertTreasuryWithdrawal,
  betMarkerNullifier,
  betWithinTransferCap,
  decodeConfig,
  decodeFlipResult,
  decodeGame,
  DRAND_EVMNET_GENESIS,
  flipHistory,
  potAfterSettle,
  gameNoteFields,
  headsFromSignature,
  type RawConfig,
  type RawGame,
  roundPublishedAt,
  SETTLE_DELAY,
  targetRound,
} from "./doublerGame.js"
import { encodeDoublerLocatorPayload } from "./doublerLinkCodec.js"
import { computeSettleWitness, fetchBeacon } from "./drandWitness.js"
import type {
  CreatedDoublerGame,
  DoublerClient,
  DoublerPastFlip,
  DoublerConfig,
  DoublerGame,
  DoublerGameParams,
  DoublerLink,
  DoublerPlayOptions,
  DoublerSendOptions,
  DoublerVariant,
  FlipResult,
  PendingFlip,
} from "./types.js"

/**
 * What a doubler client runs on, the same context PaylinkService's sponsored legs take: the wallet and its contract
 * service, the main account and its master secret, the ClaimFPC rail and the TEE signer.
 */
export interface DoublerDeps {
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
export type DoublerReadDeps = Pick<DoublerDeps, "wallet" | "contractService">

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
  deps: DoublerReadDeps,
  link: DoublerLink,
): Promise<{
  instance: ContractInstanceWithAddress
  game: Contract
  variant: DoublerVariant
  register(): Promise<void>
}> {
  const classId = link.classId.toString()
  const variant = await variantOfClass(deps.contractService, classId)
  const contractName = gameContract(variant)
  const artifact = await deps.contractService
    .getArtifactForClass(classId, contractName)
    .catch(async (error: unknown) => {
      if ((await deps.contractService.getKnownClassIds(contractName)).includes(classId)) {
        throw error
      }
      throw new WalletError("doubler.unknownClass", classId)
    })
  const instance = await getContractInstanceFromInstantiationParams(artifact, {
    salt: new Fr(0n),
    publicKeys: (await deriveKeys(link.secret)).publicKeys,
  })
  if (!instance.currentContractClassId.equals(link.classId)) {
    throw new WalletError("doubler.unknownClass", classId)
  }
  assertLinkChain(link, await linkChainInfo(deps.wallet))
  return {
    instance,
    game: Contract.at(instance.address, artifact, deps.wallet),
    variant,
    register: async () => {
      await deps.contractService.registerUserAccount(
        instance,
        link.secret,
        contractName,
        deps.wallet.pxe,
      )
      // The game tags its own Game and Config notes, so it is its own sender.
      await deps.wallet.registerSender(instance.address)
    },
  }
}

/** The contract a variant's games run. */
function gameContract(variant: DoublerVariant) {
  return variant === "pot" ? DEFAULT_CONTRACTS.potDoubler : DEFAULT_CONTRACTS.doubler
}

/** A pot game's class is one PotDoubler has had; any other class is read as a classic game's, which gameOf checks. */
async function variantOfClass(
  contractService: Pick<ContractService, "getKnownClassIds">,
  classId: string,
): Promise<DoublerVariant> {
  const pot = await contractService.getKnownClassIds(DEFAULT_CONTRACTS.potDoubler)
  return pot.includes(classId.toLowerCase()) ? "pot" : "classic"
}

/** The token at `address`, registered in this PXE with its immutables stored. */
export async function tokenAt(deps: DoublerReadDeps, address: AztecAddress): Promise<Contract> {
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
export function noTransferMeta(): Fr[] {
  return new Array<Fr>(TRANSFER_META_LEN).fill(Fr.ZERO)
}

export function intentFor(
  caller: AztecAddress,
  action: ContractFunctionInteraction,
  chainInfo: ChainInfo,
): Promise<Fr> {
  return computeAuthWitMessageHash({ caller, action }, chainInfo)
}

/** Builds and sends a TEE-attested batch the main account pays for. */
export async function sendTeeBatch(
  deps: DoublerDeps,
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
  options: DoublerSendOptions | undefined,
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
export function resolverByOwner(
  owners: [AztecAddress, SpendMetadataResolver][],
): SpendMetadataResolver {
  return async (nullified) => {
    const owned = owners.find(([owner]) => owner.equals(nullified.owner))
    if (!owned) {
      throw new WalletError("invariant", `the batch spends a note of ${nullified.owner.toString()}`)
    }
    return owned[1](nullified)
  }
}

export function txHashOf(sent: unknown): string {
  const txHash = (
    sent as { receipt?: { txHash?: { toString(): string } } }
  ).receipt?.txHash?.toString()
  if (!txHash) throw new WalletError("invariant", "a sponsored batch returned no tx hash")
  return txHash
}

/**
 * A link's game. Reads (`game`, `config`, `pending`) need only `deps`, so a visitor with no account sees the game.
 * Every send and this wallet's own bets need `signer`, resolved on the first call that does: `play`, `settle` and
 * `sweep` refuse without it, and `pending` reads no flip as this wallet's.
 */
export async function createDoublerClient(
  deps: DoublerReadDeps,
  link: DoublerLink,
  signer?: () => Promise<DoublerDeps>,
): Promise<DoublerClient> {
  const { wallet } = deps
  const { instance, game: doubler, register, variant } = await gameOf(deps, link)
  await register()
  const gameAddress = instance.address
  const bets = new Map<string, Promise<BetAccount>>()
  let signed: Promise<DoublerDeps> | undefined
  let configRead: Promise<DoublerConfig> | undefined
  let tokenRead: Promise<Contract> | undefined

  /** The account's deps, resolved once; a failed resolve is tried again. */
  const signing = (): Promise<DoublerDeps> => {
    if (!signer) {
      return Promise.reject(new WalletError("wallet.notReady", "a doubler send needs an account"))
    }
    signed ??= signer()
    signed.catch(() => (signed = undefined))
    return signed
  }

  const betAccount = (flip: bigint, pot: bigint, heads: boolean): Promise<BetAccount> => {
    const key = `${flip}:${pot}:${heads}`
    let known = bets.get(key)
    if (!known) {
      known = Promise.all([signing(), readConfig()]).then(([signedDeps, { token }]) =>
        deriveBetAccount(signedDeps, signedDeps.masterSecret, flip, {
          owner: signedDeps.account.getAddress(),
          game: gameAddress,
          token,
          pot,
          heads,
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

  const betKey = (flip: bigint, pot: bigint, heads: boolean) => `${flip}:${pot}:${heads}`
  const prepared = new Map<string, Promise<{ playCall: ContractFunctionInteraction }>>()

  /** One side of a bet, ready to send: its bet account registered, and its `play` and stake approvals stored. */
  const prepareBet = (
    flip: bigint,
    pot: bigint,
    heads: boolean,
  ): Promise<{ playCall: ContractFunctionInteraction }> => {
    const key = betKey(flip, pot, heads)
    let known = prepared.get(key)
    if (!known) {
      known = (async () => {
        const [bet, token, { sponsor }] = await Promise.all([
          betAccount(flip, pot, heads),
          tokenContract(),
          signing(),
        ])
        // The bet account approves `play` and the stake inside it from its hints; only the funding needs a signature.
        const [transferNonce, playNonce] = [Fr.random(), Fr.random()]
        const noMeta = noTransferMeta()
        const playCall = doubler.methods.play!(bet.address, pot, heads, transferNonce, playNonce)
        const stakeCall = token.methods.transfer!(
          bet.address,
          gameAddress,
          pot,
          noMeta,
          transferNonce,
        )
        await bet.register()
        await bet.approve(playCall, {
          kind: BET_PLAY,
          caller: sponsor.fpcAddress,
          amount: 0n,
          meta: noMeta,
          nonce: playNonce,
          transferNonce,
        })
        await bet.approve(stakeCall, {
          kind: BET_STAKE,
          caller: gameAddress,
          amount: pot,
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

  // A game whose opening batch never landed has no Game note to read; one found open stays open.
  let opened = false
  const readGame = async (): Promise<DoublerGame> => {
    if (!opened) {
      const [leaf] = await wallet.node.findLeavesIndexes("latest", MerkleTreeId.NULLIFIER_TREE, [
        await computeSiloedPrivateInitializationNullifier(gameAddress, instance.initializationHash),
      ])
      if (leaf?.data === undefined)
        throw new WalletError("doubler.notOpened", gameAddress.toString())
      opened = true
    }
    const { result } = await doubler.methods.get_game!().simulate({
      from: NO_FROM,
      additionalScopes: [gameAddress],
    })
    return decodeGame(result as RawGame)
  }

  // The Config note never changes, so one read serves the client's life; a failed read is tried again.
  const readConfig = (): Promise<DoublerConfig> => {
    configRead ??= doubler.methods.get_config!()
      .simulate({ from: NO_FROM, additionalScopes: [gameAddress] })
      .then(({ result }) => decodeConfig(result as RawConfig, variant))
    configRead.catch(() => (configRead = undefined))
    return configRead
  }

  const maxTransfer = once(async () => TokenService.maxNoteAmountOf((await readConfig()).token))

  const tokenContract = (): Promise<Contract> => {
    tokenRead ??= readConfig().then(({ token }) => tokenAt(deps, token))
    tokenRead.catch(() => (tokenRead = undefined))
    return tokenRead
  }

  /** The block holding flip `flip`'s bet: one nullifier lookup and one header read. */
  const findBet = async (flip: bigint): Promise<BetBlock | undefined> => {
    const [leaf] = await wallet.node.findLeavesIndexes("latest", MerkleTreeId.NULLIFIER_TREE, [
      await betMarkerNullifier(gameAddress, flip),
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
    options: DoublerSendOptions | undefined,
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

  const pending = async (): Promise<PendingFlip | undefined> => {
    const [game, config] = await Promise.all([readGame(), readConfig()])
    if (game.stake === 0n) return undefined
    const [bet, found] = await Promise.all([
      signer ? betAccount(game.flips, game.stake, game.heads) : undefined,
      findBet(game.flips),
    ])
    return {
      flip: game.flips,
      stake: game.stake,
      heads: game.heads,
      mine: bet !== undefined && game.player.equals(bet.address),
      ...(found && {
        betBlock: found.block,
        betTimestamp: Number(found.timestamp),
        targetRound: targetRound(config, found.timestamp),
      }),
    }
  }

  const play = async (
    heads: boolean,
    expectedPot: bigint,
    options?: DoublerPlayOptions,
  ): Promise<{ txHash: string; flip: bigint }> => {
    const game = await readGame()
    // A flip nobody settled yet (a loss, or a win its bettor has not claimed) settles first, inside this batch.
    const prior = game.stake === 0n ? undefined : await settlement(game)
    const pot = prior ? prior.potAfter : game.pot
    if (pot !== expectedPot) {
      throw new WalletError("doubler.potMoved", `pot ${pot}, expected ${expectedPot}`)
    }
    // A game that reads its rounds off another clock, or settles too soon after a bet, can lock a
    // stake for good or leak the result before the bet lands: never stake into one.
    const config = await readConfig()
    if (config.drandGenesis !== DRAND_EVMNET_GENESIS || config.settleDelay < SETTLE_DELAY) {
      throw new WalletError(
        "doubler.unsafeGame",
        `genesis ${config.drandGenesis}, settle delay ${config.settleDelay}`,
      )
    }
    const cap = await maxTransfer()
    if (cap !== undefined && !betWithinTransferCap(pot, config, cap)) {
      throw new WalletError("doubler.overTransferCap", `pot ${pot}, cap ${cap}`)
    }
    const flip = prior ? game.flips + 1n : game.flips
    // Started before the passkey prompt and awaited after it: on a prepared side it is already done.
    // Held as its outcome, so a failure meanwhile is not unhandled; it is thrown where the bet needs it.
    const ready = prepareBet(flip, expectedPot, heads).then(
      (prepared) => ({ prepared }),
      (error: unknown) => ({ error }),
    )
    const signedDeps = await signing()
    const { contractService, account, sponsor } = signedDeps
    const main = account.getAddress()
    const [bet, token, chainInfo] = await Promise.all([
      betAccount(flip, expectedPot, heads),
      tokenContract(),
      chainInfoFields(wallet),
    ])
    const fund: Operation = {
      kind: "transfer",
      from: main,
      to: bet.address,
      amount: expectedPot,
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
    const { playCall } = outcome.prepared
    const txHash = await sendTeeBatch(
      signedDeps,
      await tokenContract(),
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
            additionalScopes: [bet.address, gameAddress],
          },
        ],
        operationClassWitnesses: [
          undefined,
          ...(prior ? [await classWitness()] : []),
          await classWitness(),
        ],
        resolveSpendMetadata: resolverByOwner([
          [main, (await resolvers()).spend],
          [bet.address, await bet.makeSpendMetadataResolver()],
        ]),
        // The funding may consume the main account's unclaimed deposits.
        resolveDepositSpendMetadata: (await resolvers()).deposit,
        ...authorized,
      },
      [bet.address, gameAddress],
      options,
    )
    prepared.delete(betKey(flip, expectedPot, heads))
    return { txHash, flip }
  }

  /**
   * Readies both sides of the next bet on `expectedPot` before the player picks one: each side's bet account is
   * registered with its terms, and its `play` and stake approvals are stored, so a bet sends straight after the passkey.
   */
  const prepare = async (expectedPot: bigint): Promise<void> => {
    const game = await readGame()
    const flip = game.stake === 0n ? game.flips : game.flips + 1n
    await Promise.all([classWitness(), gameSpend(), resolvers(), tokenContract()])
    for (const heads of [true, false]) await prepareBet(flip, expectedPot, heads)
  }

  /**
   * The pending flip's settlement once its round is out: whether the bettor won, the pot it leaves, and the call.
   */
  const settlement = async (before: DoublerGame) => {
    const config = await readConfig()
    const found = await findBet(before.flips)
    if (!found) throw new WalletError("doubler.betNotFound", `flip ${before.flips}`)
    const round = targetRound(config, found.timestamp)
    const publishedAt = roundPublishedAt(config.drandGenesis, round)
    if (BigInt(Math.floor(Date.now() / 1000)) < publishedAt) {
      throw new WalletError("doubler.roundNotOut", `round ${round} is out at ${publishedAt}`)
    }
    const witness = computeSettleWitness(await fetchBeacon(round))
    if (witness.round !== round) {
      throw new WalletError("invariant", `got round ${witness.round}, the bet needs ${round}`)
    }
    const won = (await headsFromSignature(witness.sigX, witness.sigY)) === before.heads
    return {
      won,
      potAfter: potAfterSettle(before, config, won),
      // A classic settle pays a win to `payTo` when the player approved that, else to the bet account; a pot game's
      // pays nothing.
      call: (payTo?: { address: AztecAddress; nonce: Fr }) => {
        const args = [
          found.block,
          round,
          witness.sigX,
          witness.sigY,
          witness.c,
          witness.cInv,
          witness.sIdx,
        ] as const
        return variant === "pot"
          ? doubler.methods.settle!(...args)
          : doubler.methods.settle!(
              ...args,
              payTo?.address ?? AztecAddress.ZERO,
              payTo?.nonce ?? Fr.ZERO,
            )
      },
    }
  }

  const settle = async (options?: DoublerSendOptions): Promise<FlipResult> => {
    const [before, config] = await Promise.all([readGame(), readConfig()])
    if (before.stake === 0n) throw new WalletError("doubler.noFlipPending")
    const { won, call } = await settlement(before)
    // Only a classic win moves tokens (the payout), and only a batch that moves tokens needs the TEE.
    if (!won || variant === "pot") {
      await sendPlainBatch(call(), [gameAddress], options)
      return decodeFlipResult(before, await readGame(), config)
    }
    // This wallet's own win goes straight to the main account; anyone else's waits on its bet account for a sweep.
    const signedDeps = await signing()
    const bet = await betAccount(before.flips, before.stake, before.heads)
    const own = bet.address.equals(before.player)
    const payTo = own ? { address: signedDeps.account.getAddress(), nonce: Fr.random() } : undefined
    if (payTo) {
      await bet.register()
      await bet.approvePayout(gameAddress, payTo.nonce)
    }
    const scopes = own ? [gameAddress, bet.address] : [gameAddress]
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
    return decodeFlipResult(before, await readGame(), config)
  }

  /** Every state the game's notes kept, spent or not, in the order the game wrote them: by flips, then by position. */
  const gameStates = async (): Promise<DoublerGame[]> => {
    const storageSlot = doubler.artifact.storageLayout.game?.slot
    if (!storageSlot) throw new WalletError("invariant", "the doubler artifact has no game storage")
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
          Number(a.game.flips - b.game.flips) ||
          a.l2BlockNumber - b.l2BlockNumber ||
          a.txIndexInBlock - b.txIndexInBlock ||
          a.noteIndexInTx - b.noteIndexInTx,
      )
      .map(({ game }) => game)
  }

  /** Whether this wallet placed flip `flip` of `pot` on `heads` from `player`: never without a signer. */
  const isMine = async (flip: bigint, pot: bigint, heads: boolean, player: AztecAddress) =>
    signer !== undefined && (await betAccount(flip, pot, heads)).address.equals(player)

  /** Every bet account this wallet placed a flip of this game from: each pending state the game's notes kept names one. */
  const placedBets = async (): Promise<BetAccount[]> => {
    const placed = await Promise.all(
      (
        await gameStates()
      ).map(async (game) => {
        if (game.stake === 0n) return undefined
        const bet = await betAccount(game.flips, game.stake, game.heads)
        return bet.address.equals(game.player) ? bet : undefined
      }),
    )
    return placed.filter((bet) => bet !== undefined)
  }

  const history = async (): Promise<DoublerPastFlip[]> => {
    return Promise.all(
      flipHistory(await gameStates(), await readConfig()).map(async ({ player, ...past }) => ({
        ...past,
        mine: await isMine(past.flip, past.stake, past.heads, player),
      })),
    )
  }

  // Each bet account takes one transfer, and `publish_da` takes the last call.
  const betsPerSweep = MAX_SPONSORED_CALLS - 1

  const sweep = async (options?: DoublerSendOptions): Promise<bigint> => {
    const signedDeps = await signing()
    const { sponsor } = signedDeps
    const main = signedDeps.account.getAddress()
    const token = await tokenContract()
    const funded: { bet: BetAccount; amount: bigint }[] = []
    for (const bet of await placedBets()) {
      if (funded.length === betsPerSweep) break
      await bet.register()
      const { result } = await token.methods.balance_of!(bet.address).simulate({
        from: bet.address,
      })
      const amount = BigInt(result as bigint)
      if (amount > 0n) funded.push({ bet, amount })
    }
    if (funded.length === 0) return 0n
    const transfers = await Promise.all(
      funded.map(async ({ bet, amount }) => {
        const transfer = {
          kind: "transfer",
          from: bet.address,
          to: main,
          amount,
          authwitNonce: Fr.random(),
          meta: buildTransferMetaForSend({}),
        } satisfies Operation
        await bet.approve(buildTokenOperationCall(token, transfer, []), {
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
      await tokenContract(),
      {
        operations: transfers,
        operationClassWitnesses: transfers.map(() => undefined),
        resolveSpendMetadata: resolverByOwner(
          await Promise.all(
            funded.map(
              async ({ bet }): Promise<[AztecAddress, SpendMetadataResolver]> => [
                bet.address,
                await bet.makeSpendMetadataResolver(),
              ],
            ),
          ),
        ),
      },
      funded.map(({ bet }) => bet.address),
      options,
    )
    return funded.reduce((sum, { amount }) => sum + amount, 0n)
  }

  /** This wallet's bet address that holds the pot, when one won it. */
  const holderBet = async (game: DoublerGame): Promise<BetAccount | undefined> => {
    if (!signer || game.holder.isZero()) return undefined
    return (await placedBets()).find((bet) => bet.address.equals(game.holder))
  }

  const holding = async (): Promise<boolean> => (await holderBet(await readGame())) !== undefined

  const withdrawPot = async (options?: DoublerSendOptions): Promise<string> => {
    const [game, config, signedDeps, token] = await Promise.all([
      readGame(),
      readConfig(),
      signing(),
      tokenContract(),
    ])
    if (config.variant !== "pot") {
      throw new WalletError("doubler.notHolder", "a classic game pays its wins out")
    }
    if (game.stake !== 0n) throw new WalletError("doubler.flipPending", `flip ${game.flips}`)
    const cap = await maxTransfer()
    if (cap !== undefined && game.pot > cap) {
      throw new WalletError("doubler.overWithdrawCap", `pot ${game.pot}, cap ${cap}`)
    }
    const { contractService, account, sponsor } = signedDeps
    const main = account.getAddress()
    const nonce = Fr.random()
    const bet = await holderBet(game)
    if (bet) {
      // The bet account approves only a withdrawal to its owner, from its hint: no passkey prompt.
      const call = doubler.methods.withdraw_pot!(bet.address, main, nonce)
      await bet.register()
      await bet.approve(call, {
        kind: BET_WITHDRAW,
        caller: sponsor.fpcAddress,
        amount: 0n,
        meta: noTransferMeta(),
        nonce,
        transferNonce: Fr.ZERO,
      })
      const scopes = [gameAddress, bet.address]
      return sendTeeBatch(
        signedDeps,
        token,
        {
          operations: [{ kind: "outerCall", interaction: call, additionalScopes: scopes }],
          operationClassWitnesses: [await classWitness()],
          resolveSpendMetadata: resolverByOwner([[gameAddress, await gameSpend()]]),
        },
        scopes,
        options,
      )
    }
    if (!game.holder.isZero() || !config.admin.equals(main)) {
      throw new WalletError("doubler.notHolder", `${main.toString()} does not hold the pot`)
    }
    // The treasury's pot: sponsored calls run with the FPC as msg_sender, so the admin authorizes it through an intent.
    const call = doubler.methods.withdraw_pot!(main, main, nonce)
    const chainInfo = await chainInfoFields(wallet)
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

  const chainTime = async (): Promise<bigint> => {
    const data = await wallet.node.getBlockData("latest")
    if (!data) throw new WalletError("invariant", "the node has no latest block")
    return BigInt(data.header.globalVariables.timestamp)
  }

  const expire = async (options?: DoublerSendOptions): Promise<string> => {
    const game = await readGame()
    if (game.stake !== 0n) throw new WalletError("doubler.flipPending", `flip ${game.flips}`)
    return sendPlainBatch(doubler.methods.expire!(), [gameAddress], options)
  }

  const withdrawTreasury = async (
    amount: bigint,
    options?: DoublerSendOptions,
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
    const cap = await maxTransfer()
    if (cap !== undefined && amount > cap) {
      throw new WalletError("doubler.overWithdrawCap", `${amount} over ${cap}`)
    }
    // Sponsored calls run with the FPC as msg_sender, so the admin authorizes it through the batch's intents.
    const call = doubler.methods.withdraw_treasury!(main, main, amount, Fr.random())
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
    maxTransfer,
    pending,
    prepare,
    play,
    settle,
    sweep,
    holding,
    withdrawPot,
    withdrawTreasury,
    expire,
    chainTime,
    history,
  }
}

/** The class a new game runs: the Doubler artifact this wallet bundles, which no deployment profile names. */
export async function doublerClassId(variant: DoublerVariant): Promise<Fr> {
  const artifact = await getHardcodedArtifact(gameContract(variant))
  return (await getContractClassFromArtifact(artifact)).id
}

/**
 * Opens a new game funded from the main account's balance, under a fresh short link. One batch moves `treasury` into
 * the game, seeds its first pot, and announces the link. `save` keeps the game before the batch is sent, so a funded
 * game always has its creator's record of its seed.
 */
export async function createDoublerGame(
  deps: DoublerDeps,
  params: DoublerGameParams,
  save: (game: CreatedDoublerGame) => Promise<void>,
  options?: DoublerSendOptions,
): Promise<CreatedDoublerGame & { txHash: string }> {
  const { wallet, contractService, account, sponsor } = deps
  const main = account.getAddress()
  const tokenAddress = await contractService.getContractAddress(DEFAULT_CONTRACTS.oxideToken)
  if (!tokenAddress) throw new WalletError("invariant", "this deployment states no L2 token")
  const key = randomLinkKey()
  const link: DoublerLink = {
    secret: await linkSecret(LinkKind.Doubler, key.seed),
    classId: await doublerClassId(params.variant),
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
    LinkKind.Doubler,
    key,
    encodeDoublerLocatorPayload({
      classId: link.classId,
      chainId: link.chainId,
      rollupVersion: link.rollupVersion,
    }),
  )
  const created: CreatedDoublerGame = {
    link,
    game: instance.address,
    shortFragment: encodeLinkFragment(LinkKind.Doubler, key.seed),
  }
  const openArgs = [DRAND_EVMNET_GENESIS, SETTLE_DELAY, main, params.treasury, fundNonce] as const
  const openCall =
    params.variant === "pot"
      ? game.methods.open!(tokenAddress, main, params.seed, ...openArgs)
      : game.methods.open!(tokenAddress, main, params.seed, params.feeBps, ...openArgs)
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

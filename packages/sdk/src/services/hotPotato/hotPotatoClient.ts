/**
 * The hot potato client: one game, rebuilt from its link, read and played from this wallet's PXE. It runs on the
 * doubler's parts: the game is held in this PXE as an account from the link's secret (`potatoOf`), every send rides a
 * ClaimFPC sponsor batch (`sendTeeBatch`; both in hotPotatoParts.ts), and each grab comes from a fresh doubler bet account (see doublerBets.ts),
 * so a link holder sees only that account. A grab's bet account approves only its price going to the game, and
 * transfers back to the main account; its `heads` term means nothing here.
 *
 * A settle pays the holder's bet account, and `sweep` moves the winnings on to the main account.
 */
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import { Contract, type ContractFunctionInteraction } from "@aztec-labs/aztec.js/contracts"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { BlockNumber } from "@aztec-labs/foundation/branded-types"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { getContractClassFromArtifact } from "@aztec-labs/stdlib/contract"
import { NoteStatus } from "@aztec-labs/stdlib/note"
import { MerkleTreeId } from "@aztec-labs/stdlib/trees"
import type { ExecutionPayload } from "@aztec-labs/stdlib/tx"
import { WalletError } from "@obsidion/core/errors"
import { DEFAULT_CONTRACTS, getHardcodedArtifact } from "@obsidion/contracts"
import type { Operation, SpendMetadataResolver } from "../../oxide/index.js"
import {
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
  claimFpcSponsoredFee,
} from "../../feePaymentMethod/index.js"
import {
  authorizeSponsoredBatch,
  chainInfoFields,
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
import { buildTokenOperationCall } from "../tee/tokenOperationCall.js"
import { buildTransferMetaForSend } from "../token/transferMeta.js"
import {
  BET_STAKE,
  BET_SWEEP,
  type BetAccount,
  deriveBetAccount,
  keyedSpendMetadata,
} from "../doubler/doublerBets.js"
import { encodeHotPotatoLocatorPayload } from "./hotPotatoLink.js"
import {
  type HotPotatoDeps,
  type HotPotatoReadDeps,
  intentFor,
  noTransferMeta,
  potatoOf,
  resolverByOwner,
  sendTeeBatch,
  tokenAt,
  txHashOf,
} from "./hotPotatoParts.js"
import {
  assertHotPotatoParams,
  deadlineOf,
  decodeConfig,
  decodeGame,
  gameNoteFields,
  grabHistory,
  grabMarkerNullifier,
  hotPotatoRefusal,
  potFee,
  type RawConfig,
  type RawGame,
} from "./hotPotatoGame.js"
import type {
  CreatedHotPotatoGame,
  GrabBlock,
  HotPotatoClient,
  HotPotatoConfig,
  HotPotatoGame,
  HotPotatoGrabOptions,
  HotPotatoLink,
  HotPotatoParams,
  HotPotatoSendOptions,
  HotPotatoState,
  PastGrab,
} from "./types.js"

/** Runs a send, turning a contract refusal in its simulation into the typed error a screen shows. */
async function refusing<T>(send: Promise<T>): Promise<T> {
  try {
    return await send
  } catch (error) {
    throw hotPotatoRefusal(error)
  }
}

/** The latest block's timestamp: a call's anchor is no later, so it bounds what the contract sees as now. */
async function latestBlockTime(deps: HotPotatoReadDeps): Promise<bigint | undefined> {
  const { node } = deps.wallet
  const header = (await node.getBlockData(BlockNumber(await node.getBlockNumber())))?.header
  return header?.globalVariables.timestamp
}

/** Sends calls that move no tokens, so no TEE signs them: the main account pays, and nothing else authorizes. */
async function sendPlainBatch(
  deps: HotPotatoDeps,
  interactions: ContractFunctionInteraction[],
  classWitnesses: Awaited<ReturnType<typeof contractClassWitness>>[],
  scopes: AztecAddress[],
  options: HotPotatoSendOptions | undefined,
): Promise<string> {
  const { wallet, sponsor, account } = deps
  const main = account.getAddress()
  const paying = sponsoredAccounts(sponsor, main)
  const innerCalls = (await Promise.all(interactions.map((i) => i.request()))).flatMap(
    (r) => r.calls,
  )
  const common = {
    fpcAddress: sponsor.fpcAddress,
    fpcArtifact: await registerSponsorFpc(wallet, sponsor),
    railId: sponsor.railId,
    policy: sponsor.policy,
    ...paying.args,
    innerCalls,
    classWitnesses,
  }
  const payload: ExecutionPayload = sponsor.subscribe
    ? await buildClaimSubscribePayload({ ...common, gate: sponsor.subscribe.gate })
    : await buildClaimSponsorPayload(common)
  const txHash = txHashOf(
    await wallet.sendTx(payload, {
      from: NO_FROM,
      sendMessagesAs: main,
      additionalScopes: [...paying.scopes, ...scopes],
      fee: claimFpcSponsoredFee(sponsor.policy, innerCalls),
      operationId: options?.operationId,
      onTxHash: options?.onTxHash,
    }),
  )
  deps.onSponsored?.(sponsor)
  return txHash
}

/**
 * A link's game. Reads need only `deps`, so a visitor with no account sees the game. Every send and this wallet's own
 * grabs need `signer`, resolved on the first call that does: `grab`, `settle`, `sweep` and `cancel` refuse without it,
 * and `state` reads no grab as this wallet's.
 */
export async function createHotPotatoClient(
  deps: HotPotatoReadDeps,
  link: HotPotatoLink,
  signer?: () => Promise<HotPotatoDeps>,
): Promise<HotPotatoClient> {
  const { wallet } = deps
  const { instance, game: potato, register } = await potatoOf(deps, link)
  await register()
  const gameAddress = instance.address
  const bets = new Map<string, Promise<BetAccount>>()
  let signed: Promise<HotPotatoDeps> | undefined
  let configRead: Promise<HotPotatoConfig> | undefined
  let tokenRead: Promise<Contract> | undefined

  const signing = (): Promise<HotPotatoDeps> => {
    if (!signer) {
      return Promise.reject(
        new WalletError("wallet.notReady", "a hot potato send needs an account"),
      )
    }
    signed ??= signer()
    signed.catch(() => (signed = undefined))
    return signed
  }

  /** Fresh signer deps for a send: a cached `subscribe` leg is re-read in case another flow subscribed since. */
  const signingForSend = async (): Promise<HotPotatoDeps> => {
    const current = await signing()
    if (!current.sponsor.subscribe || !signer) return current
    signed = signer()
    signed.catch(() => (signed = undefined))
    return signed
  }

  const clearSubscribe = (used: HotPotatoDeps) => {
    if (used.sponsor.subscribe) signed = undefined
  }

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
  const chainInfo = once(() => chainInfoFields(wallet))

  const readGame = async (): Promise<HotPotatoGame> => {
    const { result } = await potato.methods.get_game!().simulate({
      from: NO_FROM,
      additionalScopes: [gameAddress],
    })
    return decodeGame(result as RawGame)
  }

  // The Config note never changes, so one read serves the client's life; a failed read is tried again.
  const readConfig = (): Promise<HotPotatoConfig> => {
    configRead ??= potato.methods.get_config!()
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

  /** The one-time account grab `grab` comes from, at `price`: the same for the same grab, so a retry reuses it. */
  const betAccount = (grab: bigint, price: bigint): Promise<BetAccount> => {
    const key = `${grab}:${price}`
    let known = bets.get(key)
    if (!known) {
      known = Promise.all([signing(), readConfig()]).then(([signedDeps, { token }]) =>
        deriveBetAccount(signedDeps, signedDeps.masterSecret, grab, {
          owner: signedDeps.account.getAddress(),
          game: gameAddress,
          token,
          pot: price,
          heads: false,
        }),
      )
      bets.set(key, known)
      known.catch(() => bets.delete(key))
    }
    return known
  }

  /** Whether `holder` is this wallet's account for grab `grab` at `paid`: never without a signer. */
  const isMine = async (grab: bigint, paid: bigint, holder: AztecAddress) =>
    signer !== undefined &&
    !holder.isZero() &&
    (await betAccount(grab, paid)).address.equals(holder)

  /** The block holding grab `grab`: one nullifier lookup and one header read. */
  const findGrab = async (grab: bigint): Promise<GrabBlock | undefined> => {
    const [leaf] = await wallet.node.findLeavesIndexes("latest", MerkleTreeId.NULLIFIER_TREE, [
      await grabMarkerNullifier(gameAddress, grab),
    ])
    if (leaf?.data === undefined) return undefined
    const header = (await wallet.node.getBlockData(BlockNumber(Number(leaf.l2BlockNumber))))?.header
    if (!header) return undefined
    return { block: Number(leaf.l2BlockNumber), timestamp: header.globalVariables.timestamp }
  }

  const state = async (): Promise<HotPotatoState> => {
    const [game, config] = await Promise.all([readGame(), readConfig()])
    const [lastGrab, chainTime, mine, opener] = await Promise.all([
      game.grabs > 0n ? findGrab(game.grabs - 1n) : undefined,
      game.grabs > 0n && !game.over ? latestBlockTime(deps) : undefined,
      game.grabs > 0n ? isMine(game.grabs - 1n, game.paid, game.holder) : false,
      signer ? signing().then((d) => d.account.getAddress().equals(config.admin)) : false,
    ])
    return {
      game,
      config,
      mine,
      opener,
      winnings: game.over && mine ? await heldBy(game.grabs - 1n, game.paid) : 0n,
      ...(lastGrab && { lastGrab, deadline: deadlineOf(config, lastGrab.timestamp) }),
      ...(chainTime !== undefined && { chainTime }),
    }
  }

  /** What the one-time account of grab `grab` at `paid` holds. */
  const heldBy = async (grab: bigint, paid: bigint): Promise<bigint> => {
    const [bet, token] = await Promise.all([betAccount(grab, paid), tokenContract()])
    await bet.register()
    const { result } = await token.methods.balance_of!(bet.address).simulate({ from: bet.address })
    return BigInt(result as bigint)
  }

  const prepared = new Map<
    string,
    Promise<{ grabCall: (lastBlock: number) => ContractFunctionInteraction }>
  >()

  /** A grab ready to send: its bet account registered, and the stake inside `grab` approved. */
  const prepareGrab = (grab: bigint, price: bigint) => {
    const key = `${grab}:${price}`
    let known = prepared.get(key)
    if (!known) {
      known = (async () => {
        const [bet, token] = await Promise.all([betAccount(grab, price), tokenContract()])
        const transferNonce = Fr.random()
        const stakeCall = token.methods.transfer!(
          bet.address,
          gameAddress,
          price,
          noTransferMeta(),
          transferNonce,
        )
        await bet.register()
        await bet.approve(stakeCall, {
          kind: BET_STAKE,
          caller: gameAddress,
          amount: price,
          meta: noTransferMeta(),
          nonce: transferNonce,
          transferNonce: Fr.ZERO,
        })
        return {
          grabCall: (lastBlock: number) =>
            potato.methods.grab!(bet.address, price, lastBlock, transferNonce),
        }
      })()
      prepared.set(key, known)
      known.catch(() => prepared.delete(key))
    }
    return known
  }

  const prepare = async (expectedPrice: bigint): Promise<void> => {
    const game = await readGame()
    if (game.over || game.price !== expectedPrice) return
    await Promise.all([
      classWitness(),
      chainInfo(),
      signing(),
      tokenContract(),
      prepareGrab(game.grabs, expectedPrice),
    ])
  }

  /** The block of the grab the next call must prove, refusing a game whose last grab the node has not got yet. */
  const lastGrabOf = async (game: HotPotatoGame): Promise<GrabBlock> => {
    const found = await findGrab(game.grabs - 1n)
    if (!found) throw new WalletError("hotPotato.grabNotFound", `grab ${game.grabs - 1n}`)
    return found
  }

  const grab = async (
    expectedPrice: bigint,
    options?: HotPotatoGrabOptions,
  ): Promise<{ txHash: string; grab: bigint }> => {
    const [game, config] = await Promise.all([readGame(), readConfig()])
    if (game.over) throw new WalletError("hotPotato.over")
    if (game.price !== expectedPrice) {
      throw new WalletError(
        "hotPotato.priceMoved",
        `price ${game.price}, expected ${expectedPrice}`,
      )
    }
    let lastBlock = 0
    if (game.grabs > 0n) {
      const [last, latest] = await Promise.all([lastGrabOf(game), latestBlockTime(deps)])
      const deadline = deadlineOf(config, last.timestamp)
      const clock = latest ?? BigInt(Math.floor(Date.now() / 1000))
      if (clock >= deadline) {
        throw new WalletError("hotPotato.timerRanOut", `deadline ${deadline}`)
      }
      lastBlock = last.block
    }
    // Started before the passkey prompt and awaited after it: on a prepared grab it is already done.
    // Held as its outcome, so a failure meanwhile is not unhandled; it is thrown where the grab needs it.
    const ready = prepareGrab(game.grabs, expectedPrice).then(
      (done) => ({ done }),
      (error: unknown) => ({ error }),
    )
    const signedDeps = await signingForSend()
    const { contractService, account, sponsor } = signedDeps
    const main = account.getAddress()
    const [bet, token, info] = await Promise.all([
      betAccount(game.grabs, expectedPrice),
      tokenContract(),
      chainInfo(),
    ])
    const fund: Operation = {
      kind: "transfer",
      from: main,
      to: bet.address,
      amount: expectedPrice,
      authwitNonce: Fr.random(),
      meta: buildTransferMetaForSend({}),
    }
    const fundIntent = await intentFor(
      sponsor.fpcAddress,
      buildTokenOperationCall(token, fund, []),
      info,
    )
    // The passkey prompt first: it has to land inside the click's user-activation window.
    const authorized = await authorizeSponsoredBatch(
      wallet,
      contractService,
      sponsor,
      main,
      account.getAuthProvider(),
      [fundIntent],
      info,
    )
    options?.onAuthorized?.()
    const outcome = await ready
    if ("error" in outcome) throw outcome.error
    const [spend, deposit] = await Promise.all([
      account.makeSpendMetadataResolver(),
      account.makeDepositSpendMetadataResolver(),
    ])
    const txHash = await refusing(
      sendTeeBatch(
        signedDeps,
        token,
        {
          operations: [
            fund,
            {
              kind: "outerCall",
              interaction: outcome.done.grabCall(lastBlock),
              additionalScopes: [bet.address, gameAddress],
            },
          ],
          operationClassWitnesses: [undefined, await classWitness()],
          resolveSpendMetadata: resolverByOwner([
            [main, spend],
            [bet.address, await bet.makeSpendMetadataResolver()],
          ]),
          // The funding may consume the main account's unclaimed deposits.
          resolveDepositSpendMetadata: deposit,
          ...authorized,
        },
        [bet.address, gameAddress],
        options,
      ),
    )
    clearSubscribe(signedDeps)
    prepared.delete(`${game.grabs}:${expectedPrice}`)
    return { txHash, grab: game.grabs }
  }

  const settle = async (options?: HotPotatoSendOptions) => {
    const [game, config] = await Promise.all([readGame(), readConfig()])
    if (game.over) throw new WalletError("hotPotato.over")
    if (game.grabs === 0n) throw new WalletError("hotPotato.noHolder")
    const last = await lastGrabOf(game)
    const deadline = deadlineOf(config, last.timestamp)
    // The contract compares the deadline with its anchor's time, which is at most the latest block's.
    const latest = await latestBlockTime(deps)
    if (latest === undefined || latest < deadline) {
      throw new WalletError(
        "hotPotato.timerRunning",
        `deadline ${deadline}, latest block ${latest}`,
      )
    }
    const signedDeps = await signingForSend()
    const mine = await isMine(game.grabs - 1n, game.paid, game.holder)
    await refusing(
      sendTeeBatch(
        signedDeps,
        await tokenContract(),
        {
          operations: [
            {
              kind: "outerCall",
              interaction: potato.methods.settle!(last.block),
              additionalScopes: [gameAddress],
            },
          ],
          operationClassWitnesses: [await classWitness()],
          resolveSpendMetadata: resolverByOwner([[gameAddress, await gameSpend()]]),
        },
        [gameAddress],
        options,
      ),
    )
    clearSubscribe(signedDeps)
    const fee = potFee(game.pot, config)
    return { payout: game.pot - fee, fee, mine }
  }

  /** Every state the game's notes kept, spent or not. */
  const gameStates = async (): Promise<HotPotatoGame[]> => {
    const storageSlot = potato.artifact.storageLayout.game?.slot
    if (!storageSlot)
      throw new WalletError("invariant", "the hot potato artifact has no game storage")
    const notes = await wallet.getNotes({
      contractAddress: gameAddress,
      owner: gameAddress,
      storageSlot,
      status: NoteStatus.ACTIVE_OR_NULLIFIED,
      scopes: [gameAddress],
    })
    return notes.map((n) => decodeGame(gameNoteFields(n.note.items)))
  }

  const history = async (): Promise<PastGrab[]> =>
    Promise.all(
      grabHistory(await gameStates()).map(async ({ holder, ...past }) => ({
        ...past,
        mine: await isMine(past.grab, past.paid, holder),
      })),
    )

  const sweep = async (options?: HotPotatoSendOptions): Promise<bigint> => {
    const game = await readGame()
    if (!game.over || game.grabs === 0n) return 0n
    if (!(await isMine(game.grabs - 1n, game.paid, game.holder))) return 0n
    const signedDeps = await signingForSend()
    const main = signedDeps.account.getAddress()
    const [bet, token, amount] = await Promise.all([
      betAccount(game.grabs - 1n, game.paid),
      tokenContract(),
      heldBy(game.grabs - 1n, game.paid),
    ])
    if (amount === 0n) return 0n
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
      caller: signedDeps.sponsor.fpcAddress,
      amount,
      meta: transfer.meta,
      nonce: transfer.authwitNonce,
      transferNonce: Fr.ZERO,
    })
    await refusing(
      sendTeeBatch(
        signedDeps,
        token,
        {
          operations: [transfer],
          operationClassWitnesses: [undefined],
          resolveSpendMetadata: resolverByOwner([
            [bet.address, await bet.makeSpendMetadataResolver()],
          ]),
        },
        [bet.address],
        options,
      ),
    )
    clearSubscribe(signedDeps)
    return amount
  }

  const cancel = async (options?: HotPotatoSendOptions): Promise<string> => {
    const signedDeps = await signingForSend()
    const { contractService, account, sponsor } = signedDeps
    const main = account.getAddress()
    const [game, config, token, info] = await Promise.all([
      readGame(),
      readConfig(),
      tokenContract(),
      chainInfo(),
    ])
    if (!config.admin.equals(main)) throw new WalletError("hotPotato.notAdmin")
    if (game.over) throw new WalletError("hotPotato.over")
    if (game.grabs > 0n) throw new WalletError("hotPotato.grabbed")
    // A pot of nothing has nothing to return: the game just waits, and nobody need cancel it.
    if (game.pot === 0n) throw new WalletError("hotPotato.invalidTerms", "nothing to return")
    // Sponsored calls run with the FPC as msg_sender, so the opener authorizes it through the batch's intents.
    const call = potato.methods.cancel!(main, Fr.random())
    // The passkey prompt first: it has to land inside the click's user-activation window.
    const authorized = await authorizeSponsoredBatch(
      wallet,
      contractService,
      sponsor,
      main,
      account.getAuthProvider(),
      [await intentFor(sponsor.fpcAddress, call, info)],
      info,
    )
    const txHash = await refusing(
      sendTeeBatch(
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
      ),
    )
    clearSubscribe(signedDeps)
    return txHash
  }

  return { state, history, prepare, grab, settle, sweep, cancel }
}

/** The class a new game runs: the HotPotato artifact this wallet bundles, which no deployment profile names. */
export async function hotPotatoClassId(): Promise<Fr> {
  const artifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.hotPotato)
  return (await getContractClassFromArtifact(artifact)).id
}

/**
 * Opens a new game under a fresh short link, with `params.seed` from the main account's balance in the pot. One batch
 * opens the game and announces the link: with a seed it moves tokens, so the TEE signs it after one passkey prompt;
 * without one nothing moves and no prompt is needed. `save` keeps the game before the batch is sent, so a funded game
 * always has its creator's record of its seed.
 */
export async function createHotPotatoGame(
  deps: HotPotatoDeps,
  params: HotPotatoParams,
  save: (game: CreatedHotPotatoGame) => Promise<void>,
  options?: HotPotatoSendOptions,
): Promise<CreatedHotPotatoGame & { txHash: string }> {
  assertHotPotatoParams(params)
  const { wallet, contractService, account, sponsor } = deps
  const main = account.getAddress()
  const tokenAddress = await contractService.getContractAddress(DEFAULT_CONTRACTS.oxideToken)
  if (!tokenAddress) throw new WalletError("invariant", "this deployment states no L2 token")
  const key = randomLinkKey()
  const link: HotPotatoLink = {
    secret: await linkSecret(LinkKind.HotPotato, key.seed),
    classId: await hotPotatoClassId(),
    ...(await linkChainInfo(wallet)),
    seed: key.seed,
  }
  const { instance, game, register } = await potatoOf(deps, link)
  const [token, chainInfo] = await Promise.all([
    tokenAt(deps, tokenAddress),
    chainInfoFields(wallet),
  ])
  const fundNonce = Fr.random()
  const seeded = params.seed > 0n
  // The passkey prompt first: it has to land inside the click's user-activation window.
  const authorized = seeded
    ? await authorizeSponsoredBatch(
        wallet,
        contractService,
        sponsor,
        main,
        account.getAuthProvider(),
        [
          await intentFor(
            instance.address,
            token.methods.transfer!(
              main,
              instance.address,
              params.seed,
              noTransferMeta(),
              fundNonce,
            ),
            chainInfo,
          ),
        ],
        chainInfo,
      )
    : undefined
  await register()
  const announce = await linkAnnounceInteraction(
    wallet,
    contractService,
    LinkKind.HotPotato,
    key,
    encodeHotPotatoLocatorPayload({
      classId: link.classId,
      chainId: link.chainId,
      rollupVersion: link.rollupVersion,
    }),
  )
  const created: CreatedHotPotatoGame = {
    link,
    game: instance.address,
    shortFragment: encodeLinkFragment(LinkKind.HotPotato, key.seed),
  }
  const openCall = game.methods.open!(
    tokenAddress,
    main,
    params.seed,
    params.price,
    params.stepBps,
    params.feeBps,
    params.timer,
    main,
    fundNonce,
  )
  await save(created)
  const witness = await contractClassWitness(instance)
  const txHash = await refusing(
    authorized
      ? sendTeeBatch(
          deps,
          token,
          {
            operations: [
              { kind: "outerCall", interaction: openCall, additionalScopes: [instance.address] },
            ],
            operationClassWitnesses: [witness],
            resolveSpendMetadata: resolverByOwner([
              [main, await account.makeSpendMetadataResolver()],
            ]),
            // The seed may consume the main account's unclaimed deposits.
            resolveDepositSpendMetadata: await account.makeDepositSpendMetadataResolver(),
            teeUnsignedInteractions: [announce],
            ...authorized,
          },
          [instance.address],
          options,
        )
      : sendPlainBatch(deps, [openCall, announce], [witness], [instance.address], options),
  )
  return { ...created, txHash }
}

export type { SpendMetadataResolver }

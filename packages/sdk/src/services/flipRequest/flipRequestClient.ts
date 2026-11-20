/**
 * The flip request client: one request's flip, rebuilt from the request, read and played from this wallet's PXE.
 * The flip is never deployed: its address follows from its class, keys derived from the request's id, and the
 * request's terms, so this PXE holds it as an account and syncs its notes like a Doubler game.
 *
 * It is played the way Doubler is, from Doubler's parts: the payer escrows from a DoublerBet one-time account funded
 * by the main account in one ClaimFPC-sponsored batch, a drand round settles it with Doubler's settle witness, and a
 * tails refund goes straight home through the bet account's payout approval.
 */
import { NO_FROM } from "@aztec-labs/aztec.js/account"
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
import { MerkleTreeId } from "@aztec-labs/stdlib/trees"
import type { ExecutionPayload } from "@aztec-labs/stdlib/tx"
import { WalletError } from "@obsidion/core/errors"
import { DEFAULT_CONTRACTS, getHardcodedArtifact } from "@obsidion/contracts"
import {
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
  claimFpcSponsoredFee,
} from "../../feePaymentMethod/index.js"
import type { Operation, SpendMetadataResolver } from "../../oxide/index.js"
import {
  authorizeSponsoredBatch,
  chainInfoFields,
  contractClassWitness,
  registerSponsorFpc,
} from "../claimFpc/claimSponsor.js"
import { sponsoredAccounts } from "../claimFpc/sponsoredAccounts.js"
import { buildTokenOperationCall } from "../tee/tokenOperationCall.js"
import { buildTransferMetaForSend } from "../token/transferMeta.js"
import {
  BET_PLAY,
  BET_STAKE,
  BET_SWEEP,
  deriveBetAccount,
  keyedSpendMetadata,
} from "../doubler/doublerBets.js"
import {
  type DoublerDeps,
  type DoublerReadDeps,
  intentFor,
  noTransferMeta,
  resolverByOwner,
  sendTeeBatch,
  tokenAt,
  txHashOf,
} from "../doubler/doublerClient.js"
import {
  betMarkerNullifier,
  headsFromSignature,
  roundPublishedAt,
  targetRound,
} from "../doubler/doublerGame.js"
import { computeSettleWitness, fetchBeacon } from "../doubler/drandWitness.js"
import {
  decodeFlip,
  decodeTerms,
  flipRequestSecret,
  flipRequestTerms,
  flipTermsHash,
  type RawFlip,
  type RawTerms,
  sameTerms,
} from "./flipRequestTerms.js"
import type {
  FlipRequestClient,
  FlipRequestLink,
  FlipRequestPlayOptions,
  FlipRequestResult,
  FlipRequestSendOptions,
  FlipRequestState,
  FlipRequestTerms,
} from "./types.js"

/** A request's flip only ever holds one escrow: Doubler's flip counter stays at 0. */
const FLIP = 0n

/**
 * The request's flip, refusing a class this build does not know. `register` puts it in this PXE as an account, so it
 * syncs the flip's notes.
 */
async function flipOf(deps: DoublerReadDeps, link: FlipRequestLink) {
  const classId = link.classId.toString()
  const artifact = await deps.contractService
    .getArtifactForClass(classId, DEFAULT_CONTRACTS.flipRequest)
    .catch(async (error: unknown) => {
      const known = await deps.contractService.getKnownClassIds(DEFAULT_CONTRACTS.flipRequest)
      if (known.includes(classId.toLowerCase())) throw error
      throw new WalletError("flipRequest.invalid", `unknown class ${classId}`)
    })
  const terms = flipRequestTerms(link)
  const secret = await flipRequestSecret(link.requestId)
  const instance = await getContractInstanceFromInstantiationParams(artifact, {
    salt: Fr.ZERO,
    publicKeys: (await deriveKeys(secret)).publicKeys,
    immutablesHash: await flipTermsHash(terms),
  })
  if (!instance.currentContractClassId.equals(link.classId)) {
    throw new WalletError("flipRequest.invalid", `unknown class ${classId}`)
  }
  return {
    secret,
    terms,
    instance,
    contract: Contract.at(instance.address, artifact, deps.wallet),
    register: async () => {
      await deps.contractService.registerUserAccount(
        instance,
        secret,
        DEFAULT_CONTRACTS.flipRequest,
        deps.wallet.pxe,
      )
      // The flip tags its own notes, so it is its own sender.
      await deps.wallet.registerSender(instance.address)
    },
  }
}

const isUnopened = (error: unknown) => error instanceof Error && /not initialized/i.test(error.message)

/**
 * Sends a batch that moves no tokens, so no TEE signs it: the main account pays and authorizes `call`. `ready` is
 * awaited after the passkey prompt, which has to land inside the click's user-activation window.
 */
async function sendAuthorizedPlainBatch(
  deps: DoublerDeps,
  call: ContractFunctionInteraction,
  instance: ContractInstanceWithAddress,
  ready: Promise<{ error?: unknown }>,
  options: FlipRequestSendOptions | undefined,
): Promise<string> {
  const { wallet, contractService, sponsor, account } = deps
  const main = account.getAddress()
  const paying = sponsoredAccounts(sponsor, main)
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
  const { error } = await ready
  if (error) throw error
  const innerCalls = [authorized.accountCall.call, ...(await call.request()).calls]
  const common = {
    fpcAddress: sponsor.fpcAddress,
    fpcArtifact: await registerSponsorFpc(wallet, sponsor),
    railId: sponsor.railId,
    policy: sponsor.policy,
    ...paying.args,
    innerCalls,
    classWitnesses: [authorized.accountCall.classWitness, await contractClassWitness(instance)],
    intentHashes: authorized.intentHashes,
    combinedAuthWitness: authorized.combinedAuthWitness,
  }
  const payload: ExecutionPayload = sponsor.subscribe
    ? await buildClaimSubscribePayload({ ...common, gate: sponsor.subscribe.gate })
    : await buildClaimSponsorPayload(common)
  return txHashOf(
    await wallet.sendTx(payload, {
      from: NO_FROM,
      sendMessagesAs: main,
      additionalScopes: [...paying.scopes, instance.address],
      fee: claimFpcSponsoredFee(sponsor.policy, innerCalls),
      operationId: options?.operationId,
      onTxHash: options?.onTxHash,
    }),
  )
}

/**
 * A request's flip. Reads need only `deps`, so a visitor sees it. Every send and this wallet's own escrow need
 * `signer`, resolved on the first call that does.
 */
export async function createFlipRequestClient(
  deps: DoublerReadDeps,
  link: FlipRequestLink,
  signer?: () => Promise<DoublerDeps>,
): Promise<FlipRequestClient> {
  const { wallet } = deps
  const { instance, contract, register, secret, terms } = await flipOf(deps, link)
  await register()
  const flipAddress = instance.address
  const stake = 2n * terms.amount
  let signed: Promise<DoublerDeps> | undefined

  const signing = (): Promise<DoublerDeps> => {
    if (!signer) {
      return Promise.reject(new WalletError("wallet.notReady", "a flip needs an account"))
    }
    signed ??= signer()
    signed.catch(() => (signed = undefined))
    return signed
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
  const flipSpend = once(() => keyedSpendMetadata(secret, instance))
  const tokenContract = once(() => tokenAt(deps, terms.token))
  const betAccount = once(async () => {
    const signedDeps = await signing()
    return deriveBetAccount(signedDeps, signedDeps.masterSecret, FLIP, {
      owner: signedDeps.account.getAddress(),
      game: flipAddress,
      token: terms.token,
      pot: stake,
      heads: false,
    })
  })

  /** The escrow, ready to send: its bet account registered, and its `play` and stake approvals stored. */
  const prepared = once(async () => {
    const [bet, token, { sponsor }] = await Promise.all([betAccount(), tokenContract(), signing()])
    // The bet account approves `play` and the stake inside it from its hints; only the funding needs a signature.
    const [transferNonce, playNonce] = [Fr.random(), Fr.random()]
    const noMeta = noTransferMeta()
    const playCall = contract.methods.play!(bet.address, stake, false, transferNonce, playNonce)
    const stakeCall = token.methods.transfer!(bet.address, flipAddress, stake, noMeta, transferNonce)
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
      caller: flipAddress,
      amount: stake,
      meta: noMeta,
      nonce: transferNonce,
      transferNonce: Fr.ZERO,
    })
    return { playCall }
  })

  // The Terms note never changes once the requester opens the flip, so one read of it serves the client's life.
  let opened: FlipRequestTerms | undefined
  const readTerms = async (): Promise<FlipRequestTerms | undefined> => {
    if (opened) return opened
    try {
      const { result } = await contract.methods.get_terms!().simulate({
        from: NO_FROM,
        additionalScopes: [flipAddress],
      })
      opened = decodeTerms(result as RawTerms)
      return opened
    } catch (error) {
      if (isUnopened(error)) return undefined
      throw error
    }
  }

  /** The flip note, or undefined while the requester has not opted in. An unopened read is read again next time. */
  const readFlip = async () => {
    const held = await readTerms()
    if (!held) return undefined
    // The address commits to the terms, so an opened flip holds exactly these.
    if (!sameTerms(held, terms)) throw new WalletError("invariant", "the flip holds other terms")
    const { result } = await contract.methods.get_flip!().simulate({
      from: NO_FROM,
      additionalScopes: [flipAddress],
    })
    return decodeFlip(result as RawFlip)
  }

  /** The block holding the escrow: one nullifier lookup and one header read. */
  const findBet = async () => {
    const [leaf] = await wallet.node.findLeavesIndexes("latest", MerkleTreeId.NULLIFIER_TREE, [
      await betMarkerNullifier(flipAddress, FLIP),
    ])
    if (leaf?.data === undefined) return undefined
    const header = (await wallet.node.getBlockData(BlockNumber(Number(leaf.l2BlockNumber))))?.header
    if (!header) return undefined
    return { block: Number(leaf.l2BlockNumber), timestamp: header.globalVariables.timestamp }
  }

  const isMine = async (payer: AztecAddress) =>
    signer !== undefined && !payer.isZero() && (await betAccount()).address.equals(payer)

  const state = async (): Promise<FlipRequestState> => {
    const flip = await readFlip()
    if (!flip) return { status: "unopened", stake: 0n, mine: false }
    const mine = await isMine(flip.payer)
    if (flip.status !== "pending") return { status: flip.status, stake: flip.stake, mine }
    const found = await findBet()
    return {
      status: "pending",
      stake: flip.stake,
      mine,
      ...(found && {
        betBlock: found.block,
        betTimestamp: Number(found.timestamp),
        targetRound: targetRound(terms, found.timestamp),
      }),
    }
  }

  const flip = async (options?: FlipRequestPlayOptions): Promise<{ txHash: string }> => {
    const current = await readFlip()
    if (!current) throw new WalletError("flipRequest.notOptedIn")
    if (current.status !== "open") throw new WalletError("flipRequest.alreadyFlipped")
    // Started before the passkey prompt and awaited after it: once prepared it is already done. Held as its outcome,
    // so a failure meanwhile is not unhandled; it is thrown where the escrow needs it.
    const ready = prepared().then(
      (value) => ({ value }),
      (error: unknown) => ({ error }),
    )
    const signedDeps = await signing()
    const { contractService, account, sponsor } = signedDeps
    const main = account.getAddress()
    const [bet, token, chainInfo] = await Promise.all([
      betAccount(),
      tokenContract(),
      chainInfoFields(wallet),
    ])
    const fund: Operation = {
      kind: "transfer",
      from: main,
      to: bet.address,
      amount: stake,
      authwitNonce: Fr.random(),
      meta: buildTransferMetaForSend({}),
    }
    // The passkey prompt first: it has to land inside the click's user-activation window.
    const authorized = await authorizeSponsoredBatch(
      wallet,
      contractService,
      sponsor,
      main,
      account.getAuthProvider(),
      [await intentFor(sponsor.fpcAddress, buildTokenOperationCall(token, fund, []), chainInfo)],
      chainInfo,
    )
    options?.onAuthorized?.()
    const outcome = await ready
    if ("error" in outcome) throw outcome.error
    const [spend, deposit] = await Promise.all([
      account.makeSpendMetadataResolver(),
      account.makeDepositSpendMetadataResolver(),
    ])
    const txHash = await sendTeeBatch(
      signedDeps,
      token,
      {
        operations: [
          fund,
          {
            kind: "outerCall",
            interaction: outcome.value.playCall,
            additionalScopes: [bet.address, flipAddress],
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
      [bet.address, flipAddress],
      options,
    )
    return { txHash }
  }

  const settle = async (options?: FlipRequestSendOptions): Promise<FlipRequestResult> => {
    const current = await readFlip()
    if (current?.status !== "pending") throw new WalletError("flipRequest.noFlipPending")
    const found = await findBet()
    if (!found) throw new WalletError("flipRequest.betNotFound")
    const round = targetRound(terms, found.timestamp)
    const publishedAt = roundPublishedAt(terms.drandGenesis, round)
    if (BigInt(Math.floor(Date.now() / 1000)) < publishedAt) {
      throw new WalletError("flipRequest.roundNotOut", `round ${round} is out at ${publishedAt}`)
    }
    const witness = computeSettleWitness(await fetchBeacon(round))
    if (witness.round !== round) {
      throw new WalletError("invariant", `got round ${witness.round}, the flip needs ${round}`)
    }
    const heads = await headsFromSignature(witness.sigX, witness.sigY)
    const signedDeps = await signing()
    // This wallet's own refund goes straight to the main account; anyone else's waits on its bet account for a sweep.
    const mine = !heads && (await isMine(current.payer))
    const payTo = mine ? { address: signedDeps.account.getAddress(), nonce: Fr.random() } : undefined
    let scopes = [flipAddress]
    if (payTo) {
      const bet = await betAccount()
      await bet.register()
      await bet.approvePayout(flipAddress, payTo.nonce)
      scopes = [flipAddress, bet.address]
    }
    const call = contract.methods.settle!(
      found.block,
      round,
      witness.sigX,
      witness.sigY,
      witness.c,
      witness.cInv,
      witness.sIdx,
      payTo?.address ?? AztecAddress.ZERO,
      payTo?.nonce ?? Fr.ZERO,
    )
    await sendTeeBatch(
      signedDeps,
      await tokenContract(),
      {
        operations: [{ kind: "outerCall", interaction: call, additionalScopes: scopes }],
        operationClassWitnesses: [await classWitness()],
        resolveSpendMetadata: resolverByOwner([[flipAddress, await flipSpend()]]),
      },
      scopes,
      options,
    )
    return { heads, stake: current.stake }
  }

  const sweep = async (options?: FlipRequestSendOptions): Promise<bigint> => {
    const signedDeps = await signing()
    const { sponsor } = signedDeps
    const main = signedDeps.account.getAddress()
    const [bet, token] = await Promise.all([betAccount(), tokenContract()])
    await bet.register()
    const { result } = await token.methods.balance_of!(bet.address).simulate({ from: bet.address })
    const amount = BigInt(result as bigint)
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
      caller: sponsor.fpcAddress,
      amount,
      meta: transfer.meta,
      nonce: transfer.authwitNonce,
      transferNonce: Fr.ZERO,
    })
    const resolve: SpendMetadataResolver = await bet.makeSpendMetadataResolver()
    await sendTeeBatch(
      signedDeps,
      token,
      {
        operations: [transfer],
        operationClassWitnesses: [undefined],
        resolveSpendMetadata: resolverByOwner([[bet.address, resolve]]),
      },
      [bet.address],
      options,
    )
    return amount
  }

  return {
    address: flipAddress,
    state,
    prepare: async () => {
      await Promise.all([classWitness(), flipSpend(), tokenContract(), prepared()])
    },
    flip,
    settle,
    sweep,
  }
}

/** The class a new flip runs: the FlipRequest artifact this wallet bundles, which no deployment profile names. */
export async function flipRequestClassId(): Promise<Fr> {
  const artifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.flipRequest)
  return (await getContractClassFromArtifact(artifact)).id
}

/** The flip address a request's link names, with no PXE: what a requester records and a payer checks. */
export async function flipRequestAddress(link: FlipRequestLink): Promise<AztecAddress> {
  const artifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.flipRequest)
  const instance = await getContractInstanceFromInstantiationParams(artifact, {
    salt: Fr.ZERO,
    publicKeys: (await deriveKeys(await flipRequestSecret(link.requestId))).publicKeys,
    immutablesHash: await flipTermsHash(flipRequestTerms(link)),
  })
  return instance.address
}

/**
 * Opts a request in: opens its flip with the request's terms, which the requester authorizes with one passkey prompt.
 * Moves no tokens. `link.requester` must be this wallet's main account.
 */
export async function openFlipRequest(
  deps: DoublerDeps,
  link: FlipRequestLink,
  options?: FlipRequestSendOptions,
): Promise<{ address: AztecAddress; txHash: string }> {
  const main = deps.account.getAddress()
  if (!link.requester.equals(main)) {
    throw new WalletError("invariant", "a flip opens for this wallet's own request")
  }
  const { instance, contract, register, terms } = await flipOf(deps, link)
  // Held as its outcome, so a failure behind the passkey prompt is not unhandled; the send throws it.
  const registered = register().then(
    () => ({}),
    (error: unknown) => ({ error }),
  )
  const call = contract.methods.open!(
    terms.requester,
    terms.token,
    terms.amount,
    terms.drandGenesis,
    terms.settleDelay,
    Fr.random(),
  )
  const txHash = await sendAuthorizedPlainBatch(deps, call, instance, registered, options)
  return { address: instance.address, txHash }
}

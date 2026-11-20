/**
 * The red envelope client: one envelope, rebuilt from its link, read and played from this wallet's PXE. It runs on the
 * doubler's rails: a never-deployed game whose link secret is its account secret, ClaimFPC batches paid from the main
 * account's subscription, Oxide's TEE for every batch that moves tokens, and the drand witness for the settle.
 *
 * A claim's address is a DoublerBet one-time account, derived from the main account's master secret and the
 * envelope, so a link holder sees only that address. A share the wallet settles itself goes straight to the main
 * account; one someone else settled waits on the claim address for `sweep`.
 */
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import type { Contract } from "@aztec-labs/aztec.js/contracts"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { BlockNumber } from "@aztec-labs/foundation/branded-types"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { getContractClassFromArtifact } from "@aztec-labs/stdlib/contract"
import { computeSiloedPrivateInitializationNullifier } from "@aztec-labs/stdlib/hash"
import { NoteStatus } from "@aztec-labs/stdlib/note"
import { MerkleTreeId } from "@aztec-labs/stdlib/trees"
import { WalletError } from "@obsidion/core/errors"
import { DEFAULT_CONTRACTS, getHardcodedArtifact } from "@obsidion/contracts"
import {
  authorizeSponsoredBatch,
  chainInfoFields,
  contractClassWitness,
  linkChainInfo,
} from "../claimFpc/claimSponsor.js"
import type { DoublerReadDeps } from "../doubler/doublerClient.js"
import { type BetAccount, deriveBetAccount, keyedSpendMetadata } from "../doubler/doublerBets.js"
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
import { encodeRedEnvelopeLocatorPayload } from "./redEnvelopeLink.js"
import {
  envelopeOf,
  intentFor,
  noTransferMeta,
  resolverByOwner,
  sendPlainBatch,
  sendTeeBatch,
  sweepClaimAddress,
  tokenAt,
  type RedEnvelopeDeps,
} from "./redEnvelopeParts.js"
import {
  assertEnvelopeTerms,
  type ClaimBlock,
  claimMarkerNullifier,
  claimNoteFields,
  claimOrder,
  decodeMessage,
  encodeMessage,
  nextBatch,
  openedNoteFields,
  REFUND_GRACE,
  SETTLE_BATCH,
  type SettledClaim,
  SHARE_UNIT,
  type WaitingClaim,
} from "./redEnvelopeRules.js"
import type {
  CreatedRedEnvelope,
  MyClaim,
  OpenedShare,
  PendingClaim,
  RedEnvelopeClient,
  RedEnvelopeConfig,
  RedEnvelopeLink,
  RedEnvelopeParams,
  RedEnvelopeSendOptions,
  RedEnvelopeState,
  RedEnvelopeView,
} from "./types.js"

/** One claim per account, so one claim address per envelope: the DoublerBet derivation's index for it. */
const CLAIM_INDEX = 0n

/** The contract's `Config` note as the utility view returns it. */
interface RawConfig {
  token: AztecAddress
  sender: AztecAddress
  total: bigint
  shares: bigint
  unit: bigint
  expires_at: bigint
  drand_genesis: bigint
  settle_delay: bigint
}

/** The contract's `State` note as the utility view returns it. */
interface RawState {
  remaining: bigint
  shares_left: bigint
  settled: bigint
  best: bigint
  refunded: bigint
}

const now = (): bigint => BigInt(Math.floor(Date.now() / 1000))

/**
 * A link's envelope. Reads need only `deps`, so a visitor with no account sees the envelope. Every send and this
 * wallet's own claim need `signer`, resolved on the first call that does.
 */
export async function createRedEnvelopeClient(
  deps: DoublerReadDeps,
  link: RedEnvelopeLink,
  signer?: () => Promise<RedEnvelopeDeps>,
): Promise<RedEnvelopeClient> {
  const { wallet } = deps
  const { instance, envelope, register } = await envelopeOf(deps, link)
  await register()
  const envelopeAddress = instance.address
  const utility = { from: NO_FROM, additionalScopes: [envelopeAddress] }

  /** Memoizes `load`; a failed load is tried again on the next call. */
  const once = <T>(load: () => Promise<T>): (() => Promise<T>) => {
    let loaded: Promise<T> | undefined
    return () => {
      loaded ??= load()
      loaded.catch(() => (loaded = undefined))
      return loaded
    }
  }

  // Do not memoize `signer()`: `sponsor.subscribe` is set only until this account's first
  // sponsored tx lands, so caching it across claim -> settle replays the one-time subscribe nullifier.
  const signing = (): Promise<RedEnvelopeDeps> => {
    if (!signer) {
      return Promise.reject(
        new WalletError("wallet.notReady", "a red envelope send needs an account"),
      )
    }
    return signer()
  }

  const myAccount = once(async (): Promise<AztecAddress> => (await signing()).account.getAddress())

  // The Config and Greeting notes never change, so one read serves the client's life.
  const readConfig = once(async (): Promise<RedEnvelopeConfig> => {
    const [config, greeting] = await Promise.all([
      envelope.methods.get_config!().simulate(utility),
      envelope.methods.get_greeting!().simulate(utility),
    ]).catch(async (e: unknown) => {
      // The utilities refuse until the open's initialization nullifier lands.
      const [leaf] = await wallet.node.findLeavesIndexes("latest", MerkleTreeId.NULLIFIER_TREE, [
        await computeSiloedPrivateInitializationNullifier(
          envelopeAddress,
          instance.initializationHash,
        ),
      ])
      if (leaf?.data === undefined)
        throw new WalletError("redEnvelope.notOpenYet", envelopeAddress.toString(), { cause: e })
      throw e
    })
    const raw = config.result as RawConfig
    return {
      token: raw.token,
      sender: raw.sender,
      total: BigInt(raw.total),
      shares: Number(raw.shares),
      unit: BigInt(raw.unit),
      expiresAt: BigInt(raw.expires_at),
      drandGenesis: BigInt(raw.drand_genesis),
      settleDelay: BigInt(raw.settle_delay),
      message: decodeMessage((greeting.result as { text: bigint[] }).text.map(BigInt)),
    }
  })

  const readState = async (): Promise<RedEnvelopeState> => {
    const { result } = await envelope.methods.get_state!().simulate(utility)
    const raw = result as RawState
    return {
      remaining: BigInt(raw.remaining),
      sharesLeft: Number(raw.shares_left),
      settled: Number(raw.settled),
      best: BigInt(raw.best),
      refunded: BigInt(raw.refunded),
    }
  }

  const tokenContract = once(
    async (): Promise<Contract> => tokenAt(deps, (await readConfig()).token),
  )
  const classWitness = once(() => contractClassWitness(instance))
  const envelopeSpend = once(() => keyedSpendMetadata(link.secret, instance))

  /** This wallet's claim address for the envelope: a DoublerBet that owes everything to the main account. */
  const claimAccount = once(async (): Promise<BetAccount> => {
    const [signed, { token }] = await Promise.all([signing(), readConfig()])
    return deriveBetAccount(signed, signed.masterSecret, CLAIM_INDEX, {
      owner: signed.account.getAddress(),
      game: envelopeAddress,
      token,
      pot: 0n,
      heads: false,
    })
  })

  /** The envelope's notes in one storage slot, spent ones included when `all`. */
  const notesAt = async (slotName: "claims" | "opened", all: boolean) => {
    const storageSlot = envelope.artifact.storageLayout[slotName]?.slot
    if (!storageSlot)
      throw new WalletError("invariant", `the envelope artifact has no ${slotName} storage`)
    return wallet.getNotes({
      contractAddress: envelopeAddress,
      owner: envelopeAddress,
      storageSlot,
      status: all ? NoteStatus.ACTIVE_OR_NULLIFIED : NoteStatus.ACTIVE,
      scopes: [envelopeAddress],
    })
  }

  /** Claims still waiting, in the order the next settle takes them. */
  const waitingClaims = async (): Promise<WaitingClaim[]> =>
    (await notesAt("claims", false)).map(({ note }) => claimNoteFields(note.items)).sort(claimOrder)

  /** Settled claims, in the order they settled. */
  const settledClaims = async (): Promise<SettledClaim[]> =>
    (await notesAt("opened", true))
      .map(({ note }) => openedNoteFields(note.items))
      .sort((a, b) => a.seq - b.seq)

  /** The block holding each claim and its timestamp: one nullifier lookup for all of them, and a header read each. */
  const findClaims = async (
    claims: readonly WaitingClaim[],
  ): Promise<(ClaimBlock | undefined)[]> => {
    if (claims.length === 0) return []
    const leaves = await wallet.node.findLeavesIndexes(
      "latest",
      MerkleTreeId.NULLIFIER_TREE,
      await Promise.all(claims.map((c) => claimMarkerNullifier(envelopeAddress, c.recipient))),
    )
    return Promise.all(
      leaves.map(async (leaf) => {
        if (leaf?.data === undefined) return undefined
        const block = Number(leaf.l2BlockNumber)
        const header = (await wallet.node.getBlockData(BlockNumber(block)))?.header
        return header && { block, timestamp: header.globalVariables.timestamp }
      }),
    )
  }

  /** This wallet's claim address, or undefined for a visitor. */
  const myAddress = async (): Promise<AztecAddress | undefined> =>
    signer ? (await claimAccount()).address : undefined

  const read = async (): Promise<RedEnvelopeView> => {
    const [config, state, waiting, settled, mineAt] = await Promise.all([
      readConfig(),
      readState(),
      waitingClaims(),
      settledClaims(),
      myAddress(),
    ])
    const isMine = (recipient: AztecAddress) => mineAt !== undefined && recipient.equals(mineAt)
    const found = await findClaims(waiting)
    const pending: PendingClaim[] = waiting.map((claim, i) => {
      const at = found[i]
      return {
        mine: isMine(claim.recipient),
        ...(at && { block: at.block, targetRound: targetRound(config, at.timestamp) }),
      }
    })
    const nextRound = nextBatch(config, waiting, found)?.round
    const opened: OpenedShare[] = settled.map((s) => ({
      seq: s.seq,
      amount: s.amount,
      mine: isMine(s.recipient),
    }))
    const myOpened = settled.find((s) => isMine(s.recipient))
    const myPending = pending.find((p) => p.mine)
    let mine: MyClaim | undefined
    if (myOpened) {
      mine = { status: "opened", amount: myOpened.amount, seq: myOpened.seq }
    } else if (myPending) {
      // A claim in the next batch settles with the batch's round: the latest of its claims'.
      const round = pending.indexOf(myPending) < SETTLE_BATCH ? nextRound : myPending.targetRound
      mine = { status: "pending", ...(round !== undefined && { targetRound: round }) }
    }
    const fromMe = signer !== undefined && config.sender.equals(await myAccount())
    return {
      config,
      state,
      opened,
      pending,
      ...(nextRound !== undefined && { nextRound }),
      ...(mine && { mine }),
      fromMe,
    }
  }

  const claim = async (options?: RedEnvelopeSendOptions): Promise<{ txHash: string }> => {
    const [config, state, signed, bet] = await Promise.all([
      readConfig(),
      readState(),
      signing(),
      claimAccount(),
    ])
    // An envelope that reads its rounds off another clock, or settles too soon after a claim, lets a claimer see its
    // draw before it claims: never claim from one.
    if (config.drandGenesis !== DRAND_EVMNET_GENESIS || config.settleDelay < SETTLE_DELAY) {
      throw new WalletError(
        "redEnvelope.unsafe",
        `genesis ${config.drandGenesis}, settle delay ${config.settleDelay}`,
      )
    }
    if (now() >= config.expiresAt) throw new WalletError("redEnvelope.expired")
    if (state.sharesLeft === 0) throw new WalletError("redEnvelope.empty")
    const main = signed.account.getAddress()
    const { result: claimed } = await envelope.methods.has_claimed!(main).simulate({
      from: NO_FROM,
      additionalScopes: [envelopeAddress, main],
    })
    if (claimed) throw new WalletError("redEnvelope.alreadyClaimed")
    await bet.register()
    const txHash = await sendPlainBatch(
      signed,
      envelope.methods.claim!(main, bet.address),
      [await classWitness()],
      [envelopeAddress, main],
      options,
    )
    return { txHash }
  }

  const settle = async (
    options?: RedEnvelopeSendOptions,
  ): Promise<{ txHash: string; mine?: bigint }> => {
    const [config, state, waiting, signed] = await Promise.all([
      readConfig(),
      readState(),
      waitingClaims(),
      signing(),
    ])
    if (waiting.length === 0) throw new WalletError("redEnvelope.nothingPending")
    const next = nextBatch(config, waiting, await findClaims(waiting.slice(0, SETTLE_BATCH)))
    // A claim's block is found once its tx lands; until then the batch has no round.
    if (!next) throw new WalletError("redEnvelope.claimNotFound")
    const { recipients, blocks, round } = next
    const publishedAt = roundPublishedAt(config.drandGenesis, round)
    if (now() < publishedAt) {
      throw new WalletError("redEnvelope.roundNotOut", `round ${round} is out at ${publishedAt}`)
    }
    const witness = computeSettleWitness(await fetchBeacon(round))
    if (witness.round !== round) {
      throw new WalletError("invariant", `got round ${witness.round}, the claims need ${round}`)
    }
    // This wallet's own share in the batch goes straight to the main account, as its claim address approves.
    const bet = await claimAccount()
    const mineIndex = recipients.findIndex((r) => r.equals(bet.address))
    const main = signed.account.getAddress()
    const payoutNonce = Fr.random()
    if (mineIndex >= 0) {
      await bet.register()
      await bet.approvePayout(envelopeAddress, payoutNonce)
    }
    const call = envelope.methods.settle!(
      recipients,
      blocks,
      round,
      witness.sigX,
      witness.sigY,
      witness.c,
      witness.cInv,
      witness.sIdx,
      mineIndex >= 0 ? mineIndex : SETTLE_BATCH,
      mineIndex >= 0 ? main : AztecAddress.ZERO,
      mineIndex >= 0 ? payoutNonce : Fr.ZERO,
    )
    const scopes = mineIndex >= 0 ? [envelopeAddress, bet.address] : [envelopeAddress]
    // With no share left, the settle moves no tokens, and only a batch that moves tokens needs the TEE.
    const txHash =
      state.sharesLeft === 0
        ? await sendPlainBatch(signed, call, [await classWitness()], scopes, options)
        : await sendTeeBatch(
            signed,
            await tokenContract(),
            {
              operations: [{ kind: "outerCall", interaction: call, additionalScopes: scopes }],
              operationClassWitnesses: [await classWitness()],
              resolveSpendMetadata: resolverByOwner([[envelopeAddress, await envelopeSpend()]]),
            },
            scopes,
            options,
          )
    if (mineIndex < 0) return { txHash }
    const opened = (await settledClaims()).find((s) => s.recipient.equals(bet.address))
    return { txHash, ...(opened && { mine: opened.amount }) }
  }

  const refund = async (
    options?: RedEnvelopeSendOptions,
  ): Promise<{ txHash: string; amount: bigint }> => {
    const [config, state, signed] = await Promise.all([readConfig(), readState(), signing()])
    if (now() < config.expiresAt + REFUND_GRACE) throw new WalletError("redEnvelope.stillOpen")
    if (state.remaining === 0n) throw new WalletError("redEnvelope.nothingLeft")
    const txHash = await sendTeeBatch(
      signed,
      await tokenContract(),
      {
        operations: [
          {
            kind: "outerCall",
            interaction: envelope.methods.refund!(),
            additionalScopes: [envelopeAddress],
          },
        ],
        operationClassWitnesses: [await classWitness()],
        resolveSpendMetadata: resolverByOwner([[envelopeAddress, await envelopeSpend()]]),
      },
      [envelopeAddress],
      options,
    )
    return { txHash, amount: state.remaining }
  }

  const sweep = async (options?: RedEnvelopeSendOptions): Promise<bigint> =>
    sweepClaimAddress(await signing(), await tokenContract(), await claimAccount(), options)

  return { read, claim, settle, refund, sweep }
}

/** The class a new envelope runs: the RedEnvelope artifact this wallet bundles, which no deployment profile names. */
export async function redEnvelopeClassId(): Promise<Fr> {
  const artifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.redEnvelope)
  return (await getContractClassFromArtifact(artifact)).id
}

/**
 * Opens a new envelope funded from the main account's balance, under a fresh short link. One batch moves the total
 * into the envelope, opens it, and announces the link; the passkey approves the funding. `save` keeps the envelope
 * before the batch is sent, so a funded envelope always has its sender's record of its seed.
 */
export async function createRedEnvelope(
  deps: RedEnvelopeDeps,
  params: RedEnvelopeParams,
  save: (created: CreatedRedEnvelope) => Promise<void>,
  options?: RedEnvelopeSendOptions,
): Promise<CreatedRedEnvelope & { txHash: string }> {
  assertEnvelopeTerms(params)
  const { wallet, contractService, account, sponsor } = deps
  const main = account.getAddress()
  const tokenAddress = await contractService.getContractAddress(DEFAULT_CONTRACTS.oxideToken)
  if (!tokenAddress) throw new WalletError("invariant", "this deployment states no L2 token")
  const key = randomLinkKey()
  const link: RedEnvelopeLink = {
    secret: await linkSecret(LinkKind.RedEnvelope, key.seed),
    classId: await redEnvelopeClassId(),
    ...(await linkChainInfo(wallet)),
    seed: key.seed,
  }
  const { instance, envelope, register } = await envelopeOf(deps, link)
  const [token, chainInfo] = await Promise.all([
    tokenAt(deps, tokenAddress),
    chainInfoFields(wallet),
  ])
  const fundNonce = Fr.random()
  const fundCall = token.methods.transfer!(
    main,
    instance.address,
    params.total,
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
    LinkKind.RedEnvelope,
    key,
    encodeRedEnvelopeLocatorPayload({
      classId: link.classId,
      chainId: link.chainId,
      rollupVersion: link.rollupVersion,
    }),
  )
  const created: CreatedRedEnvelope = {
    link,
    envelope: instance.address,
    shortFragment: encodeLinkFragment(LinkKind.RedEnvelope, key.seed),
  }
  const openCall = envelope.methods.open!(
    tokenAddress,
    main,
    params.total,
    params.shares,
    SHARE_UNIT,
    now() + BigInt(params.ttlSeconds),
    DRAND_EVMNET_GENESIS,
    SETTLE_DELAY,
    encodeMessage(params.message),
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
      // The total may consume the main account's unclaimed deposits.
      resolveDepositSpendMetadata: await account.makeDepositSpendMetadataResolver(),
      teeUnsignedInteractions: [announce],
      ...authorized,
    },
    [instance.address],
    options,
  )
  return { ...created, txHash }
}

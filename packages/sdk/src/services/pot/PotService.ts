/**
 * One account's pot calls and reads. Every send is ClaimFPC-sponsored: the FPC dispatches the
 * calls, so a call that names the account (`join`, `contribute`, `propose`, `approve`) carries the
 * account's authorization, and a call that moves the token rides the TEE pipeline as an
 * `outerCall`. Each send tags its messages as the account, which keeps them on the account's own
 * delivery sequence to the pot. The `Pot` contract doc says what each call does.
 */
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import { computeAuthWitMessageHash } from "@aztec-labs/aztec.js/authorization"
import type { ContractFunctionInteraction } from "@aztec-labs/aztec.js/contracts"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { ContractInstanceWithAddress } from "@aztec-labs/stdlib/contract"
import type { RegisteredTeeSigner } from "@oxide/oxide-client/types.js"
import type {
  DepositSpendMetadataResolver,
  SpendMetadataResolver,
} from "@oxide/oxide-client/token_operations_collector.js"
import {
  type ContractService,
  DEFAULT_CONTRACTS,
  PotContract,
  registerContractInPXE,
} from "@obsidion/contracts"
import type { ObsidionWallet, TxHashCallback } from "../../obsidion/ObsidionWallet.js"
import type { ObsidionAccount } from "../../obsidion/alpha/account/ObsidionAccount.js"
import { buildClaimPayload, claimFpcSponsoredFee } from "../../feePaymentMethod/index.js"
import {
  authorizeSponsoredBatch,
  chainInfoFields,
  contractClassWitness,
  registerSponsorFpc,
  type ClaimSponsorContext,
} from "../claimFpc/claimSponsor.js"
import { sponsoredAccounts } from "../claimFpc/sponsoredAccounts.js"
import { sentReceipt } from "../helpers/sentReceipt.js"
import { buildOuterCall } from "../tee/outerCall.js"
import { buildSponsoredTeeOperation } from "../tee/sponsoredTeeOperation.js"
import type { TokenService } from "../token/TokenService.js"
import { buildTransferMetaForSend } from "../token/transferMeta.js"
import { potInstance, potSpendMetadataResolver, registerPotKeys } from "./potKeys.js"
import {
  POT_MAX_MEMBERS,
  potApprovers,
  potConfigArgs,
  potConfigOf,
  potInvitesArgs,
  potMembers,
  potProposalArgs,
  potProposalHash,
  potProposals,
  potTagField,
  type PotConfig,
  type PotConfigResult,
  type PotJoinedEvent,
  type PotMember,
  type PotProposal,
  type PotProposalSeen,
  type PotProposedEvent,
  type PotShareNote,
} from "./potRules.js"

export interface PotDeps {
  wallet: ObsidionWallet
  contractService: ContractService
  tokenService: TokenService
  account: ObsidionAccount
  teeSigner: RegisteredTeeSigner
}

/** A pot this PXE holds the keys of. */
export interface Pot {
  secret: Fr
  instance: ContractInstanceWithAddress
  contract: PotContract
}

export interface PotProposalState extends PotProposalSeen {
  /** The members who approved it; read only while it can still run. */
  approvers: AztecAddress[]
}

export interface PotRefunded {
  account: AztecAddress
  shares: bigint
  amount: bigint
}

/** Everything the pot holds, read at one anchor block. */
export interface PotState {
  config: PotConfig
  /** In invite order. */
  invitees: Fr[]
  members: PotMember[]
  /** What runs paid out. */
  paid: bigint
  /** Set by `close_down`: every share then, and what was left for them. */
  refunds?: { shares: bigint; balance: bigint }
  refunded: PotRefunded[]
  /** Oldest first. */
  proposals: PotProposalState[]
  anchorBlock: number
  /** The anchor block's unix time: the clock every call checks. */
  anchorTime: bigint
}

export interface PotSendOptions {
  operationId?: string
  onTxHash?: TxHashCallback
}

/** A send the account signs. */
export interface PotSignedSendOptions extends PotSendOptions {
  /** Stops the send up to its passkey prompt. */
  signal?: AbortSignal
  /** The account signed: the send needs nothing more from the user. */
  onSigned?: () => void
}

type Authorized = Awaited<ReturnType<typeof authorizeSponsoredBatch>>

export class PotService {
  /** The members this PXE already scans as senders. */
  private readonly senders = new Set<string>()

  constructor(private readonly deps: PotDeps) {}

  /** The pot `secret` derives, with its keys and instance in this PXE. */
  async pot(secret: Fr, classId?: Fr): Promise<Pot> {
    const { wallet, contractService } = this.deps
    const artifact = classId
      ? await contractService.getArtifactForClass(classId.toString(), DEFAULT_CONTRACTS.pot)
      : await contractService.getArtifactForContract(DEFAULT_CONTRACTS.pot)
    const instance = await potInstance(artifact, secret)
    await registerContractInPXE(wallet.pxe, instance, artifact)
    await registerPotKeys(wallet.pxe, instance, secret)
    return { secret, instance, contract: PotContract.at(instance.address, artifact, wallet) }
  }

  /** The pot's config, members, payments and refunds, at one anchor block. */
  async read(pot: Pot): Promise<PotState> {
    const { value, anchorBlock } = await this.deps.wallet.getSnapshot(() => this.readAt(pot))
    await this.registerMemberSenders(value.members)
    return { ...value, anchorBlock }
  }

  /**
   * Opens a pot and claims `inviteSecret`'s seat in it, in one tx. Until it lands anyone holding
   * the pot's secret can open it on other terms.
   */
  async openAndJoin(
    pot: Pot,
    config: PotConfig,
    invitees: Fr[],
    inviteSecret: Fr,
    amount: bigint,
    tag: string | undefined,
    sponsor: ClaimSponsorContext,
    opts: PotSignedSendOptions = {},
  ): Promise<string> {
    const open = pot.contract.methods.open(potConfigArgs(config), potInvitesArgs(invitees))
    return this.sendJoin(pot, [open], inviteSecret, amount, tag, sponsor, opts)
  }

  /** Claims the invite `inviteSecret` opens, paying in `amount`. */
  async join(
    pot: Pot,
    inviteSecret: Fr,
    amount: bigint,
    tag: string | undefined,
    sponsor: ClaimSponsorContext,
    opts: PotSignedSendOptions = {},
  ): Promise<string> {
    return this.sendJoin(pot, [], inviteSecret, amount, tag, sponsor, opts)
  }

  /** `join`, after the calls `first` in the same tx. */
  private async sendJoin(
    pot: Pot,
    first: ContractFunctionInteraction[],
    inviteSecret: Fr,
    amount: bigint,
    tag: string | undefined,
    sponsor: ClaimSponsorContext,
    opts: PotSignedSendOptions,
  ): Promise<string> {
    const meta = buildTransferMetaForSend({ senderTag: tag })
    const transferNonce = Fr.random()
    const call = pot.contract.methods.join(
      this.user(),
      inviteSecret,
      potTagField(tag),
      amount,
      meta,
      transferNonce,
      Fr.random(),
    )
    return this.sendPayIn(pot, call, amount, meta, transferNonce, sponsor, opts, first)
  }

  async contribute(
    pot: Pot,
    amount: bigint,
    tag: string | undefined,
    sponsor: ClaimSponsorContext,
    opts: PotSignedSendOptions = {},
  ): Promise<string> {
    const meta = buildTransferMetaForSend({ senderTag: tag })
    const transferNonce = Fr.random()
    const call = pot.contract.methods.contribute(
      this.user(),
      amount,
      meta,
      transferNonce,
      Fr.random(),
    )
    return this.sendPayIn(pot, call, amount, meta, transferNonce, sponsor, opts)
  }

  /** Proposes a payment, which counts as the proposer's approval. */
  async propose(
    pot: Pot,
    proposal: PotProposal,
    sponsor: ClaimSponsorContext,
    opts: PotSignedSendOptions = {},
  ): Promise<string> {
    const call = pot.contract.methods.propose(this.user(), potProposalArgs(proposal), Fr.random())
    const authorized = await this.authorize(
      sponsor,
      [await this.intent(sponsor.fpcAddress, call)],
      opts,
    )
    return this.sendPlain(pot, call, sponsor, opts, authorized)
  }

  async approve(
    pot: Pot,
    proposalHash: Fr,
    sponsor: ClaimSponsorContext,
    opts: PotSignedSendOptions = {},
  ): Promise<string> {
    const call = pot.contract.methods.approve(this.user(), proposalHash, Fr.random())
    const authorized = await this.authorize(
      sponsor,
      [await this.intent(sponsor.fpcAddress, call)],
      opts,
    )
    return this.sendPlain(pot, call, sponsor, opts, authorized)
  }

  /** Runs a proposal its `approvers` approved; the pot pays. */
  async execute(
    pot: Pot,
    proposal: PotProposal,
    approvers: AztecAddress[],
    sponsor: ClaimSponsorContext,
    opts: PotSendOptions = {},
  ): Promise<string> {
    const call = pot.contract.methods.execute(potProposalArgs(proposal), potApprovers(approvers))
    return this.sendPayOut(pot, [call], sponsor, opts)
  }

  /**
   * Approves a proposal that lacks only the account's approval and runs it in the same tx.
   * `approvers`: the members who approved before.
   */
  async approveAndExecute(
    pot: Pot,
    proposal: PotProposal,
    approvers: AztecAddress[],
    sponsor: ClaimSponsorContext,
    opts: PotSignedSendOptions = {},
  ): Promise<string> {
    const args = potProposalArgs(proposal)
    const approve = pot.contract.methods.approve(
      this.user(),
      await potProposalHash(args),
      Fr.random(),
    )
    const execute = pot.contract.methods.execute(args, potApprovers([...approvers, this.user()]))
    const authorized = await this.authorize(
      sponsor,
      [await this.intent(sponsor.fpcAddress, approve)],
      opts,
    )
    return this.sendPayOut(pot, [approve, execute], sponsor, opts, authorized)
  }

  /** Refunds `account` its part of what is left; the funds go only to `account`. */
  async refund(
    pot: Pot,
    account: AztecAddress,
    sponsor: ClaimSponsorContext,
    opts: PotSendOptions = {},
  ): Promise<string> {
    return this.sendPayOut(pot, [pot.contract.methods.refund(account)], sponsor, opts)
  }

  /**
   * Counts every member's shares once the pot has expired, so refunds can start, and refunds
   * `account` in the same tx.
   */
  async closeDownAndRefund(
    pot: Pot,
    account: AztecAddress,
    sponsor: ClaimSponsorContext,
    opts: PotSendOptions = {},
  ): Promise<string> {
    const m = pot.contract.methods
    return this.sendPayOut(pot, [m.close_down(), m.refund(account)], sponsor, opts)
  }

  private user(): AztecAddress {
    return this.deps.account.getAddress()
  }

  private async readAt(pot: Pot): Promise<Omit<PotState, "anchorBlock">> {
    const { wallet } = this.deps
    const address = pot.instance.address
    const scope = { from: this.user(), additionalScopes: [address] }
    const m = pot.contract.methods
    const events = <T>(name: keyof typeof PotContract.events) =>
      wallet
        .getPrivateEvents<T>(PotContract.events[name], {
          contractAddress: address,
          scopes: [address],
        })
        .then((found) => found.map(({ event }) => event))

    const [config, invites, shareNotes, state, closedDown, header] = await Promise.all([
      m.get_config().simulate(scope),
      m.get_invites().simulate(scope),
      m.get_members().simulate(scope),
      m.get_state().simulate(scope),
      m.is_closed_down().simulate(scope),
      wallet.pxe.getSyncedBlockHeader(),
    ])
    const [joined, proposed, executed, refunded] = await Promise.all([
      events<PotJoinedEvent>("Joined"),
      events<PotProposedEvent>("Proposed"),
      events<{ proposal_hash: bigint }>("Executed"),
      events<PotRefunded>("Refunded"),
    ])
    const refunds = closedDown.result
      ? ((await m.get_refunds().simulate(scope)).result as { shares: bigint; balance: bigint })
      : undefined

    const potConfig = potConfigOf(config.result as PotConfigResult)
    const invitees = (invites.result as bigint[]).map((invitee) => new Fr(invitee))
    const members = potMembers(invitees, shareNotes.result as (PotShareNote | undefined)[], joined)
    const anchorTime = header.globalVariables.timestamp
    const accounts = members.map(({ account }) => account)
    const seen = potProposals(
      proposed,
      executed.map(({ proposal_hash }) => proposal_hash),
      anchorTime,
      potConfig.expiresAt,
    )
    const proposals = await Promise.all(
      seen.map(
        async (proposal): Promise<PotProposalState> => ({
          ...proposal,
          approvers: proposal.live ? await this.approvers(pot, proposal.hash, accounts) : [],
        }),
      ),
    )
    return {
      config: potConfig,
      invitees: invitees.filter((invitee) => !invitee.isZero()),
      members,
      paid: (state.result as { paid: bigint }).paid,
      ...(refunds ? { refunds } : {}),
      refunded,
      proposals,
      anchorTime,
    }
  }

  /**
   * The pot's token notes are tagged by whoever sent them, so a member's PXE finds them once it
   * knows every member as a sender. A newly known one counts from the next read.
   */
  private async registerMemberSenders(members: PotMember[]): Promise<void> {
    for (const { account } of members) {
      if (this.senders.has(account.toString()) || account.equals(this.user())) continue
      await this.deps.wallet.registerSender(account)
      this.senders.add(account.toString())
    }
  }

  private async approvers(pot: Pot, hash: Fr, accounts: AztecAddress[]): Promise<AztecAddress[]> {
    const padded = [
      ...accounts,
      ...Array.from({ length: POT_MAX_MEMBERS - accounts.length }, () => AztecAddress.ZERO),
    ]
    const { result } = await pot.contract.methods
      .approvals(hash, padded)
      .simulate({ from: this.user(), additionalScopes: [pot.instance.address] })
    return accounts.filter((_, i) => (result as boolean[])[i])
  }

  /** The account's one signature over `intents`, and its call in the batch that authorizes them. */
  private async authorize(
    sponsor: ClaimSponsorContext,
    intents: Fr[],
    opts: PotSignedSendOptions,
  ): Promise<Authorized> {
    const { wallet, contractService, account } = this.deps
    const authorized = await authorizeSponsoredBatch(
      wallet,
      contractService,
      sponsor,
      this.user(),
      account.getAuthProvider(),
      intents,
      await chainInfoFields(wallet),
      opts.signal,
    )
    opts.onSigned?.()
    return authorized
  }

  /** A call with no token effect that names the account, which `authorized` it. */
  private async sendPlain(
    pot: Pot,
    call: ContractFunctionInteraction,
    sponsor: ClaimSponsorContext,
    opts: PotSendOptions,
    authorized: Authorized,
  ): Promise<string> {
    const { wallet } = this.deps
    const user = this.user()
    const fpcArtifact = await registerSponsorFpc(wallet, sponsor)
    const paying = sponsoredAccounts(sponsor, user)
    const potCall = (await call.request()).calls[0]!
    const potWitness = await contractClassWitness(pot.instance)
    const innerCalls = [authorized.accountCall.call, potCall]
    const payload = await buildClaimPayload(
      {
        fpcAddress: sponsor.fpcAddress,
        fpcArtifact,
        railId: sponsor.railId,
        policy: sponsor.policy,
        ...paying.args,
        innerCalls,
        classWitnesses: [authorized.accountCall.classWitness, potWitness],
        intentHashes: authorized.intentHashes,
        combinedAuthWitness: authorized.combinedAuthWitness,
      },
      sponsor.subscribe?.gate,
    )
    const sent = await wallet.sendTx(payload, {
      from: NO_FROM,
      sendMessagesAs: user,
      additionalScopes: [...paying.scopes, pot.instance.address],
      fee: claimFpcSponsoredFee(sponsor.policy, innerCalls),
      operationId: opts.operationId,
      kind: "pot",
      onTxHash: opts.onTxHash,
    })
    return sentReceipt(sent, "a pot send").txHash.toString()
  }

  /**
   * `join` or `contribute`, after the calls `first` in the same tx: the pot pulls `amount` from
   * the account, which authorizes both.
   */
  private async sendPayIn(
    pot: Pot,
    call: ContractFunctionInteraction,
    amount: bigint,
    meta: Fr[],
    transferNonce: Fr,
    sponsor: ClaimSponsorContext,
    opts: PotSignedSendOptions,
    first: ContractFunctionInteraction[] = [],
  ): Promise<string> {
    const { account, tokenService } = this.deps
    const token = await tokenService.getTokenContract()
    const pull = token.methods.transfer!(
      this.user(),
      pot.instance.address,
      amount,
      meta,
      transferNonce,
    )
    const authorized = await this.authorize(
      sponsor,
      [await this.intent(sponsor.fpcAddress, call), await this.intent(pot.instance.address, pull)],
      opts,
    )
    return this.sendTee(pot, [...first, call], sponsor, opts, {
      authorized,
      resolveSpendMetadata: await account.makeSpendMetadataResolver(),
      // The pull may claim the account's unclaimed deposits on the way.
      resolveDepositSpendMetadata: await account.makeDepositSpendMetadataResolver(),
    })
  }

  /** Calls that end in `execute` or `refund`: the pot spends its own notes. */
  private async sendPayOut(
    pot: Pot,
    calls: ContractFunctionInteraction[],
    sponsor: ClaimSponsorContext,
    opts: PotSendOptions,
    authorized?: Authorized,
  ): Promise<string> {
    return this.sendTee(pot, calls, sponsor, opts, {
      authorized,
      resolveSpendMetadata: await potSpendMetadataResolver(pot.instance, pot.secret),
    })
  }

  private async sendTee(
    pot: Pot,
    calls: ContractFunctionInteraction[],
    sponsor: ClaimSponsorContext,
    opts: PotSendOptions,
    spend: {
      authorized?: Authorized
      resolveSpendMetadata: SpendMetadataResolver
      resolveDepositSpendMetadata?: DepositSpendMetadataResolver
    },
  ): Promise<string> {
    const { wallet, tokenService, teeSigner } = this.deps
    const user = this.user()
    const fpcArtifact = await registerSponsorFpc(wallet, sponsor)
    const paying = sponsoredAccounts(sponsor, user)
    const potWitness = await contractClassWitness(pot.instance)
    const op = await buildSponsoredTeeOperation(
      { wallet, node: wallet.node as never, operationId: opts.operationId },
      {
        fpcAddress: sponsor.fpcAddress,
        fpcArtifact,
        railId: sponsor.railId,
        policy: sponsor.policy,
        ...paying.args,
        tokenContract: await tokenService.getTokenContract(),
        signer: teeSigner,
        operations: calls.map((interaction) => ({
          kind: "outerCall" as const,
          interaction,
          additionalScopes: [pot.instance.address],
        })),
        buildOperationCall: buildOuterCall,
        resolveSpendMetadata: spend.resolveSpendMetadata,
        resolveDepositSpendMetadata: spend.resolveDepositSpendMetadata,
        operationClassWitnesses: calls.map(() => potWitness),
        ...spend.authorized,
        gate: sponsor.subscribe?.gate,
      },
    )
    const sent = await wallet.sendTx(op.payload, {
      from: NO_FROM,
      sendMessagesAs: user,
      additionalScopes: [...paying.scopes, ...op.sendOpts.additionalScopes],
      finalize: op.sendOpts.finalize,
      fee: op.sendOpts.fee,
      operationId: opts.operationId,
      kind: "pot",
      onTxHash: opts.onTxHash,
    })
    return sentReceipt(sent, "a pot send").txHash.toString()
  }

  private async intent(caller: AztecAddress, action: ContractFunctionInteraction): Promise<Fr> {
    return computeAuthWitMessageHash({ caller, action }, await chainInfoFields(this.deps.wallet))
  }
}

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
import type { TxReceipt } from "@aztec-labs/aztec.js/tx"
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
import {
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
  claimFpcSponsoredFee,
} from "../../feePaymentMethod/index.js"
import {
  authorizeSponsoredBatch,
  chainInfoFields,
  contractClassWitness,
  registerSponsorFpc,
  type ClaimSponsorContext,
} from "../claimFpc/claimSponsor.js"
import { sponsoredAccounts } from "../claimFpc/sponsoredAccounts.js"
import { buildSponsoredTeeOperation } from "../tee/sponsoredTeeOperation.js"
import type { OperationCallBuilder } from "../tee/teeOperation.js"
import type { TokenService } from "../token/TokenService.js"
import { buildTransferMetaForSend } from "../token/transferMeta.js"
import { potInstance, potSpendMetadataResolver, registerPotKeys } from "./potKeys.js"
import {
  POT_MAX_MEMBERS,
  potApprovers,
  potConfigArgs,
  potInvitesArgs,
  potProposalArgs,
  potTagField,
  potTagOf,
  type PotConfig,
  type PotProposal,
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

export interface PotMember {
  /** The invite the member claimed. */
  invitee: Fr
  account: AztecAddress
  /** One per unit paid in; none once refunded. */
  shares: bigint
  /** What the member's `Joined` event claims. A reader checks it against the Registry. */
  tag?: string
}

export interface PotProposalState extends PotProposal {
  hash: Fr
  proposer: AztecAddress
  /** The members who approved it; read only while it can still run. */
  approvers: AztecAddress[]
  executed: boolean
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
  /** Stops the send up to its passkey prompt. */
  signal?: AbortSignal
}

const outerCall: OperationCallBuilder = (op, capsules) => {
  if (op.kind !== "outerCall") throw new Error(`a pot batch carries no ${op.kind} operation`)
  return op.interaction.with({ capsules, authWitnesses: op.authwits ?? [] })
}

const txHashOf = (sent: unknown): string => {
  const txHash = (sent as { receipt?: TxReceipt }).receipt?.txHash?.toString()
  if (!txHash) throw new Error("a pot send returned no tx hash")
  return txHash
}

interface ShareNoteResult {
  account: AztecAddress
  shares: bigint
}

/** Event and utility fields decode as bigints. */
interface JoinedEvent {
  account: AztecAddress
  amount: bigint
  tag: bigint
}

interface ProposedEvent {
  proposal_hash: bigint
  proposer: AztecAddress
  salt: bigint
  valid_until: bigint
  recipient: AztecAddress
  amount: bigint
}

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

    const { value, anchorBlock } = await wallet.getSnapshot(async () => {
      const [config, invites, shareNotes, state, closedDown, header] = await Promise.all([
        m.get_config().simulate(scope),
        m.get_invites().simulate(scope),
        m.get_members().simulate(scope),
        m.get_state().simulate(scope),
        m.is_closed_down().simulate(scope),
        wallet.pxe.getSyncedBlockHeader(),
      ])
      const [joined, proposed, executed, refunded] = await Promise.all([
        events<JoinedEvent>("Joined"),
        events<ProposedEvent>("Proposed"),
        events<{ proposal_hash: bigint }>("Executed"),
        events<PotRefunded>("Refunded"),
      ])
      const refunds = closedDown.result
        ? ((await m.get_refunds().simulate(scope)).result as { shares: bigint; balance: bigint })
        : undefined

      const slots = (invites.result as bigint[]).map((invitee) => new Fr(invitee))
      const tags = new Map(
        joined.map(({ account, tag }) => [account.toString(), potTagOf(new Fr(tag))]),
      )
      const members = (shareNotes.result as (ShareNoteResult | undefined)[]).flatMap(
        (note, i): PotMember[] =>
          note
            ? [
                {
                  invitee: slots[i]!,
                  account: note.account,
                  shares: note.shares,
                  tag: tags.get(note.account.toString()),
                },
              ]
            : [],
      )
      const anchorTime = header.globalVariables.timestamp
      const ran = new Set(executed.map(({ proposal_hash }) => proposal_hash))
      const accounts = members.map(({ account }) => account)
      const proposals = await Promise.all(
        dedupe(proposed).map(async (p): Promise<PotProposalState> => {
          const hash = new Fr(p.proposal_hash)
          const isExecuted = ran.has(p.proposal_hash)
          const live = !isExecuted && p.valid_until > anchorTime
          return {
            hash,
            proposer: p.proposer,
            salt: new Fr(p.salt),
            validUntil: p.valid_until,
            recipient: p.recipient,
            amount: p.amount,
            approvers: live ? await this.approvers(pot, hash, accounts) : [],
            executed: isExecuted,
          }
        }),
      )
      return {
        config: configOf(config.result as ConfigResult),
        invitees: slots.filter((invitee) => !invitee.isZero()),
        members,
        paid: (state.result as { paid: bigint }).paid,
        ...(refunds ? { refunds } : {}),
        refunded,
        proposals,
        anchorTime,
      }
    })
    // The pot's token notes are tagged by whoever sent them, so a member's PXE finds them once it
    // knows every member as a sender. A newly known one counts from the next read.
    for (const { account } of value.members) {
      if (this.senders.has(account.toString()) || account.equals(this.user())) continue
      await wallet.registerSender(account)
      this.senders.add(account.toString())
    }
    return { ...value, anchorBlock }
  }

  /** Opens a pot. Until it lands anyone holding the pot's secret can open it on other terms. */
  async open(
    pot: Pot,
    config: PotConfig,
    invitees: Fr[],
    sponsor: ClaimSponsorContext,
    opts: PotSendOptions = {},
  ): Promise<string> {
    const call = pot.contract.methods.open(potConfigArgs(config), potInvitesArgs(invitees))
    return this.sendPlain(pot, call, sponsor, false, opts)
  }

  /** Claims the invite `inviteSecret` opens, paying in `amount`. */
  async join(
    pot: Pot,
    inviteSecret: Fr,
    amount: bigint,
    tag: string | undefined,
    sponsor: ClaimSponsorContext,
    opts: PotSendOptions = {},
  ): Promise<string> {
    const user = this.user()
    const meta = buildTransferMetaForSend({ senderTag: tag })
    const transferNonce = Fr.random()
    const call = pot.contract.methods.join(
      user,
      inviteSecret,
      potTagField(tag),
      amount,
      meta,
      transferNonce,
      Fr.random(),
    )
    return this.sendPayIn(pot, call, amount, meta, transferNonce, sponsor, opts)
  }

  async contribute(
    pot: Pot,
    amount: bigint,
    tag: string | undefined,
    sponsor: ClaimSponsorContext,
    opts: PotSendOptions = {},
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
    opts: PotSendOptions = {},
  ): Promise<string> {
    const call = pot.contract.methods.propose(this.user(), potProposalArgs(proposal), Fr.random())
    return this.sendPlain(pot, call, sponsor, true, opts)
  }

  async approve(
    pot: Pot,
    proposalHash: Fr,
    sponsor: ClaimSponsorContext,
    opts: PotSendOptions = {},
  ): Promise<string> {
    const call = pot.contract.methods.approve(this.user(), proposalHash, Fr.random())
    return this.sendPlain(pot, call, sponsor, true, opts)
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
    return this.sendPayOut(pot, call, sponsor, opts)
  }

  /** Counts every member's shares once the pot has expired, so refunds can start. */
  async closeDown(
    pot: Pot,
    sponsor: ClaimSponsorContext,
    opts: PotSendOptions = {},
  ): Promise<string> {
    return this.sendPlain(pot, pot.contract.methods.close_down(), sponsor, false, opts)
  }

  /** Refunds `account` its part of what is left; the funds go only to `account`. */
  async refund(
    pot: Pot,
    account: AztecAddress,
    sponsor: ClaimSponsorContext,
    opts: PotSendOptions = {},
  ): Promise<string> {
    return this.sendPayOut(pot, pot.contract.methods.refund(account), sponsor, opts)
  }

  private user(): AztecAddress {
    return this.deps.account.getAddress()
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

  /** A call with no token effect. `authorize`: it names the account, which signs for it. */
  private async sendPlain(
    pot: Pot,
    call: ContractFunctionInteraction,
    sponsor: ClaimSponsorContext,
    authorize: boolean,
    opts: PotSendOptions,
  ): Promise<string> {
    const { wallet, contractService, account } = this.deps
    const user = this.user()
    const fpcArtifact = await registerSponsorFpc(wallet, sponsor)
    const paying = sponsoredAccounts(sponsor, user)
    const potCall = (await call.request()).calls[0]!
    const potWitness = await contractClassWitness(pot.instance)
    const authorized = authorize
      ? await authorizeSponsoredBatch(
          wallet,
          contractService,
          sponsor,
          user,
          account.getAuthProvider(),
          [await this.intent(sponsor.fpcAddress, call)],
          await chainInfoFields(wallet),
          opts.signal,
        )
      : undefined
    const innerCalls = authorized ? [authorized.accountCall.call, potCall] : [potCall]
    const common = {
      fpcAddress: sponsor.fpcAddress,
      fpcArtifact,
      railId: sponsor.railId,
      policy: sponsor.policy,
      ...paying.args,
      innerCalls,
      classWitnesses: authorized ? [authorized.accountCall.classWitness, potWitness] : [potWitness],
      ...(authorized && {
        intentHashes: authorized.intentHashes,
        combinedAuthWitness: authorized.combinedAuthWitness,
      }),
    }
    const payload = sponsor.subscribe
      ? await buildClaimSubscribePayload({ ...common, gate: sponsor.subscribe.gate })
      : await buildClaimSponsorPayload(common)
    const sent = await wallet.sendTx(payload, {
      from: NO_FROM,
      sendMessagesAs: user,
      additionalScopes: [...paying.scopes, pot.instance.address],
      fee: claimFpcSponsoredFee(sponsor.policy, innerCalls),
      operationId: opts.operationId,
      kind: "pot",
      onTxHash: opts.onTxHash,
    })
    return txHashOf(sent)
  }

  /** `join` or `contribute`: the pot pulls `amount` from the account, which authorizes both. */
  private async sendPayIn(
    pot: Pot,
    call: ContractFunctionInteraction,
    amount: bigint,
    meta: Fr[],
    transferNonce: Fr,
    sponsor: ClaimSponsorContext,
    opts: PotSendOptions,
  ): Promise<string> {
    const { wallet, contractService, account, tokenService } = this.deps
    const user = this.user()
    const token = await tokenService.getTokenContract()
    const pull = token.methods.transfer!(user, pot.instance.address, amount, meta, transferNonce)
    const authorized = await authorizeSponsoredBatch(
      wallet,
      contractService,
      sponsor,
      user,
      account.getAuthProvider(),
      [await this.intent(sponsor.fpcAddress, call), await this.intent(pot.instance.address, pull)],
      await chainInfoFields(wallet),
      opts.signal,
    )
    return this.sendTee(pot, call, sponsor, opts, {
      authorized,
      resolveSpendMetadata: await account.makeSpendMetadataResolver(),
      // The pull may claim the account's unclaimed deposits on the way.
      resolveDepositSpendMetadata: await account.makeDepositSpendMetadataResolver(),
    })
  }

  /** `execute` or `refund`: the pot spends its own notes, and the account signs nothing. */
  private async sendPayOut(
    pot: Pot,
    call: ContractFunctionInteraction,
    sponsor: ClaimSponsorContext,
    opts: PotSendOptions,
  ): Promise<string> {
    return this.sendTee(pot, call, sponsor, opts, {
      resolveSpendMetadata: await potSpendMetadataResolver(pot.instance, pot.secret),
    })
  }

  private async sendTee(
    pot: Pot,
    call: ContractFunctionInteraction,
    sponsor: ClaimSponsorContext,
    opts: PotSendOptions,
    spend: {
      authorized?: Awaited<ReturnType<typeof authorizeSponsoredBatch>>
      resolveSpendMetadata: SpendMetadataResolver
      resolveDepositSpendMetadata?: DepositSpendMetadataResolver
    },
  ): Promise<string> {
    const { wallet, tokenService, teeSigner } = this.deps
    const user = this.user()
    const fpcArtifact = await registerSponsorFpc(wallet, sponsor)
    const paying = sponsoredAccounts(sponsor, user)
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
        operations: [
          { kind: "outerCall", interaction: call, additionalScopes: [pot.instance.address] },
        ],
        buildOperationCall: outerCall,
        resolveSpendMetadata: spend.resolveSpendMetadata,
        resolveDepositSpendMetadata: spend.resolveDepositSpendMetadata,
        operationClassWitnesses: [await contractClassWitness(pot.instance)],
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
    return txHashOf(sent)
  }

  private async intent(caller: AztecAddress, action: ContractFunctionInteraction): Promise<Fr> {
    return computeAuthWitMessageHash({ caller, action }, await chainInfoFields(this.deps.wallet))
  }
}

interface ConfigResult {
  token: AztecAddress
  transfer_cap: bigint
  min_contribution: bigint
  threshold: bigint
  max_members: bigint
  expires_at: bigint
}

function configOf(c: ConfigResult): PotConfig {
  return {
    token: c.token,
    transferCap: c.transfer_cap,
    minContribution: c.min_contribution,
    threshold: Number(c.threshold),
    maxMembers: Number(c.max_members),
    expiresAt: c.expires_at,
  }
}

/** A proposal's event once, the first copy found. */
function dedupe(events: ProposedEvent[]): ProposedEvent[] {
  const seen = new Set<string>()
  return events.filter(({ proposal_hash }) => {
    const key = proposal_hash.toString()
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/**
 * A link's cash-out, rebuilt in a browser that did not make it. The burn's recovery events go to
 * the link's escrow, whose keys the link derives, so the link alone rebuilds the record: whoever
 * reopens the link sees the cash-out and, once it stalls, can release or recover it.
 */
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { WalletError } from "@obsidion/core/errors"
import {
  memoryStore,
  paylinkIdentity,
  task,
  within,
  type Service,
  type Task,
  type WithdrawalRecord,
} from "@obsidion/front-core/headless"
import {
  decodePaylinkInline,
  readPaylinkEscrowNote,
  registerEscrow,
  type ContractService,
  type ObsidionWallet,
  type PaylinkParams,
} from "@obsidion/sdk"
import { rescanToken, type RescanDeps } from "../withdraw/withdrawGateway"

const BACKOFF = { baseMs: 30_000, maxMs: 10 * 60_000 }

type LinkChain = { wallet: ObsidionWallet; contractService: ContractService }

export interface LinkCashOutRescan {
  task: Task
  /** Asks for the cash-out of the link `fragment` names, which this browser holds no record of. */
  want(fragment: string): void
}

/** What a link's rebuild reads from the chain. */
export interface LinkCashOutReads {
  /** The link's escrow and its note's amount, read at the chain head. */
  escrowNote(chain: LinkChain, params: PaylinkParams): Promise<{ escrow: string; amount: bigint }>
  scan: typeof rescanToken
}

async function escrowNote(chain: LinkChain, params: PaylinkParams) {
  const { amount } = await readPaylinkEscrowNote(chain, params)
  const { instance } = await registerEscrow(chain, params)
  return { escrow: instance.address.toString(), amount }
}

/**
 * The cash-out of `fragment`'s link on Main's token, as records: none for a link claimed to an
 * account, taken back or spent on a signup. Throws `scan.incomplete` when a burn did not read.
 */
export async function rebuildLinkCashOut(
  deps: RescanDeps,
  chain: LinkChain,
  fragment: string,
  reads: LinkCashOutReads = { escrowNote, scan: rescanToken },
): Promise<WithdrawalRecord[]> {
  const params = decodePaylinkInline(fragment)
  // The note read moves the anchor to the chain head: the burn can be newer than the session's anchor.
  const [note, tuple] = await Promise.all([reads.escrowNote(chain, params), deps.deployment()])
  const { wallet, contractService } = chain
  const token = AztecAddress.fromStringUnsafe(tuple.l2Token)
  let unread = false
  const skip = () => {
    unread = true
  }
  const rebuilt = await reads.scan(
    // The scan sights a burn it cannot read yet, such as one its node has not indexed.
    { ...deps, onSighted: skip },
    wallet,
    note.escrow,
    {
      tokenService: {
        fetchTokenInformation: () => deps.chain.tokenImmutablesOf(tuple.l2Token).read(),
        getTokenContract: () => wallet.ensureTokenImmutablesStored(contractService, token),
      },
      tuple,
      label: "link",
      paylink: { id: paylinkIdentity(params), noteAmount: note.amount },
    },
    skip,
  )
  if (unread) throw new WalletError("scan.incomplete", "link rescan could not read every burn")
  return rebuilt
}

/** Rebuilds the wanted link's cash-out, once per link. A failed pass retries on the Runtime's backoff. */
export function linkCashOutRescan(
  needs: { wallet: Service<ObsidionWallet>; contractService: Service<ContractService> },
  rebuild: (chain: LinkChain, fragment: string) => Promise<unknown>,
): LinkCashOutRescan {
  const wanted = memoryStore<string | undefined>(undefined)
  const read = new Set<string>()
  const rescan = task("linkCashOutRescan", {
    needs,
    on: { wanted: wanted.readonly },
    every: "once",
    backoff: BACKOFF,
    async run({ wallet, contractService, wanted, signal }) {
      if (!wanted || read.has(wanted)) return
      await within(rebuild({ wallet, contractService }, wanted), "linkCashOutRescan", { signal })
      if (!signal.aborted) read.add(wanted)
    },
  })
  return {
    task: rescan,
    want(fragment) {
      if (wanted.get() !== fragment) wanted.set(fragment)
    },
  }
}

declare module "@obsidion/front-core/headless" {
  interface SessionParts {
    linkCashOutRescan: Pick<LinkCashOutRescan, "want">
  }
}

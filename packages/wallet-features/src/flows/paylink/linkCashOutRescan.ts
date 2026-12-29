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
  registerEscrow,
  type ContractService,
  type ObsidionWallet,
} from "@obsidion/sdk"
import { rescanToken, type RescanDeps } from "../withdraw/withdrawGateway"

const BACKOFF = { baseMs: 30_000, maxMs: 10 * 60_000 }

export interface LinkCashOutRescan {
  task: Task
  /** Asks for the cash-out of the link `fragment` names, which this browser holds no record of. */
  want(fragment: string): void
}

/**
 * The burn of `fragment`'s escrow on Main's token, as records: none for a link claimed to an
 * account or taken back. Throws `scan.incomplete` when an executor's terms did not read.
 */
export async function rebuildLinkCashOut(
  deps: RescanDeps,
  { wallet, contractService }: { wallet: ObsidionWallet; contractService: ContractService },
  fragment: string,
): Promise<WithdrawalRecord[]> {
  const params = decodePaylinkInline(fragment)
  const [{ instance }, tuple] = await Promise.all([
    registerEscrow({ wallet, contractService }, params),
    deps.deployment(),
  ])
  const token = AztecAddress.fromStringUnsafe(tuple.l2Token)
  let skipped = false
  const rebuilt = await rescanToken(
    deps,
    wallet,
    instance.address.toString(),
    {
      tokenService: {
        fetchTokenInformation: () => deps.chain.tokenImmutablesOf(tuple.l2Token).read(),
        getTokenContract: () => wallet.ensureTokenImmutablesStored(contractService, token),
      },
      tuple,
      label: "link",
      paylinkId: paylinkIdentity(params),
    },
    () => (skipped = true),
  )
  if (skipped) throw new WalletError("scan.incomplete", "link rescan ran without every executor")
  return rebuilt
}

/** Rebuilds the wanted link's cash-out, once per link. A failed pass retries on the Runtime's backoff. */
export function linkCashOutRescan(
  needs: { wallet: Service<ObsidionWallet>; contractService: Service<ContractService> },
  rebuild: (
    chain: { wallet: ObsidionWallet; contractService: ContractService },
    fragment: string,
  ) => Promise<unknown>,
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

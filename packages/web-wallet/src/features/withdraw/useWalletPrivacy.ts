import { useState } from "react"
import type { Address } from "viem"
import { useStore } from "@obsidion/front-core"
import { l1PublicClient } from "../../config/oxideTuple"
import { useSession, type Session } from "../../session/session"
import { localVerdict, withdrawalsTo } from "./addressFacts"
import type { AddressFacts } from "./addressFacts"
import { isEtherfiContact } from "./etherfi"
import { privacyLevel, privacyRing } from "./privacyRing"
import type { PrivacyLevel, PrivacyRing } from "./privacyRing"
import { useWithdrawals } from "./useWithdrawals"
import copy from "./PrivacyBadge.copy"
import type { SavedL1Wallet } from "../../session/savedL1Wallets"

/** One wallet's ring, its level, and the public name behind its identity segment. */
export interface WalletPrivacy {
  ring: PrivacyRing
  level: PrivacyLevel
  /** Its ENS name, or the app that names it. */
  name?: string
  /** How many times this wallet withdrew to it. */
  withdrawals: number
  /** Its ETH on L1; undefined when the read did not answer. */
  balance?: bigint
}

/** Rates one address from its facts; an ether.fi address is named by the app. */
export function ratePrivacy(facts: AddressFacts, etherfi: boolean): WalletPrivacy {
  const { local, nonce, balance, withdrawals } = facts
  const activity =
    nonce === undefined || balance === undefined ? undefined : nonce > 0 || balance > 0n
  const name = etherfi ? copy.etherfiName : facts.ensName || undefined
  const ring = privacyRing({ local, activity, named: !!name })
  return { ring, level: privacyLevel(ring), name, withdrawals, balance }
}

/** What L1 says about one address; each fact is undefined when its read did not answer. */
export type ChainFacts = Pick<AddressFacts, "nonce" | "balance" | "ensName">

/** One address's L1 activity and public name; an ether.fi address reads no name. */
export async function readChainFacts(
  page: Session["page"],
  address: Address,
  etherfi: boolean,
): Promise<ChainFacts> {
  const client = l1PublicClient(page.config)
  const [nonce, balance, ens] = await Promise.allSettled([
    client.getTransactionCount({ address }),
    client.getBalance({ address }),
    etherfi ? Promise.resolve(null) : page.chain.ensName(address).read(),
  ])
  return {
    nonce: nonce.status === "fulfilled" ? nonce.value : undefined,
    balance: balance.status === "fulfilled" ? balance.value : undefined,
    ensName: ens.status === "fulfilled" ? ens.value : undefined,
  }
}

interface Rated {
  address: Address
  etherfi: boolean
}

/** Rates each saved wallet; a re-rating keeps the last ratings until it lands. */
export function useWalletPrivacy(wallets: SavedL1Wallet[]): Map<string, WalletPrivacy> {
  const { page } = useSession()
  const { records } = useWithdrawals()
  const [chainFacts] = useState(() =>
    page.query<[readonly Rated[], number], ChainFacts[]>("walletChainFacts", {
      load: (rated) =>
        Promise.all(rated.map(({ address, etherfi }) => readChainFacts(page, address, etherfi))),
    }),
  )
  const asked = wallets.map((w) => ({ address: w.address, etherfi: isEtherfiContact(w.entry) }))
  // A new withdrawal reads the wallets' activity again.
  const read = useStore(chainFacts(asked, records.length))
  const [held, setHeld] = useState<{ rated: Rated[]; facts: ChainFacts[] }>()
  if (read.status === "ready" && read.value !== held?.facts)
    setHeld({ rated: asked, facts: read.value })
  const shown = read.status === "ready" ? { rated: asked, facts: read.value } : held
  const contacts = wallets.map((w) => w.entry)
  return new Map(
    (shown?.rated ?? []).map(({ address, etherfi }, i): [string, WalletPrivacy] => {
      const lower = address.toLowerCase()
      const local = localVerdict(lower, records, contacts)
      const facts = { ...shown!.facts[i], local, withdrawals: withdrawalsTo(lower, records) }
      return [lower, ratePrivacy({ ...facts, localRead: true }, etherfi)]
    }),
  )
}

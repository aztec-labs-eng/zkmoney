import { useState } from "react"
import type { Address } from "viem"
import { useLookup } from "@obsidion/front-core"
import type { Contact, WithdrawalRecord } from "@obsidion/front-core"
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

/** Rates one address from this wallet's own records, its L1 activity and its public name. */
export async function rateAddress(
  page: Session["page"],
  address: Address,
  {
    records,
    contacts,
    etherfi,
  }: { records: readonly WithdrawalRecord[]; contacts: Contact[]; etherfi: boolean },
): Promise<WalletPrivacy> {
  const client = l1PublicClient(page.config)
  const lower = address.toLowerCase()
  const [nonce, balance, ens] = await Promise.allSettled([
    client.getTransactionCount({ address }),
    client.getBalance({ address }),
    etherfi ? Promise.resolve(null) : page.chain.ensName(address),
  ])
  return ratePrivacy(
    {
      nonce: nonce.status === "fulfilled" ? nonce.value : undefined,
      balance: balance.status === "fulfilled" ? balance.value : undefined,
      ensName: ens.status === "fulfilled" ? ens.value : undefined,
      local: localVerdict(lower, records, contacts),
      withdrawals: withdrawalsTo(lower, records),
      localRead: true,
    },
    etherfi,
  )
}

/** Rates each saved wallet; a re-rating keeps the last ratings until it lands. */
export function useWalletPrivacy(wallets: SavedL1Wallet[]): Map<string, WalletPrivacy> {
  const { page } = useSession()
  const { records } = useWithdrawals()
  // The key stands for the wallets and the records they are rated against.
  const key = wallets.map((w) => w.address).join() + records.length
  const lookup = useLookup(
    key,
    async () => {
      const contacts = wallets.map((w) => w.entry)
      const entries = await Promise.all(
        wallets.map(
          async (wallet): Promise<[string, WalletPrivacy]> => [
            wallet.address.toLowerCase(),
            await rateAddress(page, wallet.address, {
              records,
              contacts,
              etherfi: isEtherfiContact(wallet.entry),
            }),
          ],
        ),
      )
      return new Map(entries)
    },
    { delayMs: 0 },
  )
  const [rated, setRated] = useState(new Map<string, WalletPrivacy>())
  if (lookup.status === "answered" && lookup.value !== rated) setRated(lookup.value)
  return lookup.status === "answered" ? lookup.value : rated
}

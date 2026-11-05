import { useEffect, useState } from "react"
import type { Address } from "viem"
import { lookupEnsName } from "@obsidion/front-core"
import type { Contact, WithdrawalRecord } from "@obsidion/front-core"
import { getConfig } from "../../config/env"
import { l1PublicClient } from "../../config/oxideTuple"
import { ensClient } from "../../lib/ens"
import { localVerdict, withdrawalsTo } from "./addressFacts"
import type { AddressFacts } from "./addressFacts"
import { isEtherfiContact } from "./etherfi"
import { privacyLevel, privacyRing } from "./privacyRing"
import type { PrivacyLevel, PrivacyRing } from "./privacyRing"
import { useWithdrawals } from "./useWithdrawals"
import type { SavedL1Wallet } from "../../session/savedL1Wallets"

/** One wallet's ring, its label, and the answers behind each segment. */
export interface WalletPrivacy {
  ring: PrivacyRing
  level: PrivacyLevel
  used: string
  transactions: string
  named: string
  /** Its ETH on L1; undefined when the read did not answer. */
  balance?: bigint
}

const ETHERFI_NAME = "App · ether.fi"

/** Rates one address from its facts; an ether.fi address is named by the app. */
export function ratePrivacy(facts: AddressFacts, etherfi: boolean): WalletPrivacy {
  const { local, nonce, balance, withdrawals } = facts
  const activity =
    nonce === undefined || balance === undefined ? undefined : nonce > 0 || balance > 0n
  const name = etherfi ? ETHERFI_NAME : facts.ensName || undefined
  const ring = privacyRing({ local, activity, named: !!name })
  return {
    ring,
    level: privacyLevel(ring),
    used:
      local?.kind === "linked-deposit"
        ? "Deposited from here"
        : withdrawals > 0
        ? `Withdrew here ${withdrawals}×`
        : local
        ? "Withdrew here"
        : "No",
    transactions: activity === undefined ? "Couldn't check" : activity ? "Yes" : "No",
    named: name ?? "No",
    balance,
  }
}

/** Rates one address from this wallet's own records, its L1 activity and its public name. */
export async function rateAddress(
  address: Address,
  {
    records,
    contacts,
    etherfi,
  }: { records: readonly WithdrawalRecord[]; contacts: Contact[]; etherfi: boolean },
): Promise<WalletPrivacy> {
  const client = l1PublicClient(getConfig())
  const lower = address.toLowerCase()
  const [nonce, balance, ens] = await Promise.allSettled([
    client.getTransactionCount({ address }),
    client.getBalance({ address }),
    etherfi ? Promise.resolve(null) : lookupEnsName(ensClient, address),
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

/** Rates each saved wallet. */
export function useWalletPrivacy(wallets: SavedL1Wallet[]): Map<string, WalletPrivacy> {
  const { records } = useWithdrawals()
  const [rated, setRated] = useState(new Map<string, WalletPrivacy>())
  const key = wallets.map((w) => w.address).join() + records.length
  useEffect(() => {
    let stale = false
    const contacts = wallets.map((w) => w.entry)
    void Promise.all(
      wallets.map(
        async (wallet): Promise<[string, WalletPrivacy]> => [
          wallet.address.toLowerCase(),
          await rateAddress(wallet.address, {
            records,
            contacts,
            etherfi: isEtherfiContact(wallet.entry),
          }),
        ],
      ),
    ).then((entries) => !stale && setRated(new Map(entries)))
    return () => {
      stale = true
    }
    // The key stands for the wallets and the records they are rated against.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  return rated
}

import { useEffect, useState } from "react"
import type { Address } from "viem"
import { lookupEnsName } from "@obsidion/front-core"
import { getConfig } from "../../config/env"
import { l1PublicClient } from "../../config/oxideTuple"
import { ensClient } from "../../lib/ens"
import { isEtherfiContact } from "./etherfi"
import { localVerdict } from "./freshAddressCheck"
import { privacyLevel, privacyRing, type PrivacyLevel, type PrivacyRing } from "./privacyRing"
import { useWithdrawals } from "./useWithdrawals"
import type { SavedL1Wallet } from "./WithdrawScreen"

/** One saved wallet's ring, its label, and the answers behind each segment. */
export interface WalletPrivacy {
  ring: PrivacyRing
  level: PrivacyLevel
  used: string
  transactions: string
  named: string
}

/** Rates each saved wallet from this wallet's own records, its L1 activity and its public name. */
export function useWalletPrivacy(wallets: SavedL1Wallet[]): Map<string, WalletPrivacy> {
  const { records } = useWithdrawals()
  const [rated, setRated] = useState(new Map<string, WalletPrivacy>())
  const key = wallets.map((w) => w.address).join() + records.length
  useEffect(() => {
    let stale = false
    const client = l1PublicClient(getConfig())
    const contacts = wallets.map((w) => w.entry)
    void Promise.all(
      wallets.map(async (wallet): Promise<[string, WalletPrivacy]> => {
        const address = wallet.address.toLowerCase()
        const local = localVerdict(address, records, contacts)
        const [nonce, balance, ens] = await Promise.allSettled([
          client.getTransactionCount({ address: wallet.address }),
          client.getBalance({ address: wallet.address }),
          isEtherfiContact(wallet.entry)
            ? Promise.resolve(null)
            : lookupEnsName(ensClient, wallet.address as Address),
        ])
        const read = nonce.status === "fulfilled" && balance.status === "fulfilled"
        const activity = read ? nonce.value > 0 || balance.value > 0n : undefined
        const name = isEtherfiContact(wallet.entry)
          ? "App · ether.fi"
          : ens.status === "fulfilled" && ens.value
          ? ens.value
          : undefined
        const ring = privacyRing({ local, activity, named: !!name })
        const withdrawals = records.filter(
          (r) => !r.intent && r.phase !== "failed" && r.recipient.toLowerCase() === address,
        ).length
        return [
          address,
          {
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
          },
        ]
      }),
    ).then((entries) => !stale && setRated(new Map(entries)))
    return () => {
      stale = true
    }
    // The key stands for the wallets and the records they are rated against.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  return rated
}

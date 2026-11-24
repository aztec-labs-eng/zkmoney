/**
 * An account's donate page on a link: the amount, the confirm sheet, then the donation as a
 * sponsored withdrawal to the link's Ethereum address, and its going.
 */
import { useNavigate } from "react-router-dom"
import { useScreener, useStore } from "@obsidion/front-core/react"
import type { DonationLink } from "@obsidion/sdk"
import { PrimaryGradientButton } from "@obsidion/web-ds"
import { donateFlowDeps, openDonateFlow } from "@obsidion/wallet-features/flows/donate/donateFlow"
import { selectDonationTerms } from "@obsidion/wallet-features/flows/donate/donationTerms"
import {
  donateBlock,
  donateStart,
  type DonateLimits,
  type DonateState,
} from "@obsidion/wallet-features/flows/donate/donateTransition"
import { usdWhole } from "@obsidion/wallet-features/format"
import { fmt } from "../../../lib/fmt"
import { useSession } from "../../../session/session"
import { usdAtomic } from "../../../ui/format"
import { useScreenFlow } from "../../../ui/useScreenFlow"
import { useTxAmountCap } from "../../token/useTxAmountCap"
import { ConfirmSheet } from "../ConfirmSheet/ConfirmSheet"
import { DonatePage } from "../DonatePage/DonatePage"
import { Donated } from "../Donated/Donated"
import { Donating } from "../Donating/Donating"
import shared from "../donate.copy"
import copy from "./DonateScreen.copy"
import styles from "./DonateScreen.module.css"

export function DonateScreen({
  link,
  seed,
  decimals,
  amount,
  start,
}: {
  link: DonationLink
  seed: Uint8Array
  decimals: number
  /** Whole dollars the link names. */
  amount?: bigint
  /** The state it opens on, for the dev mocks. */
  start?: Partial<DonateState>
}) {
  const session = useSession()
  const navigate = useNavigate()
  const screener = useScreener()
  const terms = selectDonationTerms(
    useStore(session.page.activeExecutorTerms),
    useTxAmountCap(),
    decimals,
  )
  const balance = useStore(session.balances.view)
  const spendable = balance.main?.atomic ?? 0n
  const limits: DonateLimits = {
    terms: !!link.terms,
    maxAtomic: terms.maxAtomic,
    account: {
      feeAtomic: terms.feeAtomic,
      balanceAtomic: balance.readThisSession ? spendable : undefined,
    },
  }
  const flow = useScreenFlow({ link, limits, screener }, (latest) =>
    openDonateFlow(donateFlowDeps(session, donateStart(amount, decimals, start), decimals), latest),
  )
  const s = useStore(flow.state)
  const block = donateBlock(s, limits)
  const chosen = s.choice.atomic === undefined ? undefined : usdWhole(s.choice.atomic, decimals)

  if (s.donated !== undefined)
    return (
      <Donated
        link={link}
        seed={seed}
        donated={s.donated}
        decimals={decimals}
        onDone={() => navigate("/")}
      />
    )
  if (s.stage && !s.confirming) return <Donating link={link} amount={chosen} stage={s.stage} />

  return (
    <DonatePage
      link={link}
      decimals={decimals}
      header={balance.known ? usdAtomic(spendable, decimals) : undefined}
      state={s}
      maxAtomic={terms.maxAtomic}
      feeAtomic={terms.feeAtomic}
      over={block === "over"}
      onPreset={flow.preset}
      onOther={flow.other}
      onAccept={flow.accept}
      footer={
        block === "short" && chosen ? (
          <p className={styles.note}>
            {fmt(copy.short, { balance: usdAtomic(spendable, decimals), amount: chosen })}
          </p>
        ) : undefined
      }
      action={
        block === "short" ? (
          <PrimaryGradientButton title={copy.addMoney} onClick={() => navigate("/deposit")} />
        ) : (
          <PrimaryGradientButton
            title={
              s.failure
                ? copy.retry
                : chosen === undefined
                ? shared.donate
                : fmt(shared.donateAmount, { amount: chosen })
            }
            isDisabled={block !== undefined}
            isLoading={!balance.readThisSession}
            onClick={flow.confirm}
          />
        )
      }
    >
      {s.confirming && chosen !== undefined && s.choice.atomic !== undefined && (
        <ConfirmSheet
          link={link}
          amount={chosen}
          amountAtomic={s.choice.atomic}
          decimals={decimals}
          feeAtomic={terms.feeAtomic}
          stage={s.stage}
          onClose={flow.close}
          onDonate={() => void flow.submit()}
        />
      )}
    </DonatePage>
  )
}

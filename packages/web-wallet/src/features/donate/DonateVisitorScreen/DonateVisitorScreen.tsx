/** A visitor's donate page: Donate asks them to log in or create an account, then comes back. */
import { useStore } from "@obsidion/front-core/react"
import type { DonationLink } from "@obsidion/sdk"
import { PrimaryGradientButton } from "@obsidion/web-ds"
import { atomicDollars } from "@obsidion/wallet-features/donate/donationAmounts"
import { openDonateChoiceFlow } from "@obsidion/wallet-features/flows/donate/donateFlow"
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
import { Modal } from "../../../ui/Modal"
import { useScreenFlow } from "../../../ui/useScreenFlow"
import { useTxAmountCap } from "../../token/useTxAmountCap"
import { DonatePage } from "../DonatePage/DonatePage"
import shared from "../donate.copy"
import common from "../donate.module.css"
import copy from "./DonateVisitorScreen.copy"
import styles from "./DonateVisitorScreen.module.css"

export function DonateVisitorScreen({
  link,
  decimals,
  amount,
  start,
  onLogIn,
  onCreate,
}: {
  link: DonationLink
  decimals: number
  /** Whole dollars the link names. */
  amount?: bigint
  /** The state it opens on, for the dev mocks. */
  start?: Partial<DonateState>
  /** Each takes the whole dollars chosen. */
  onLogIn: (dollars: bigint) => void
  onCreate: (dollars: bigint) => void
}) {
  const { page } = useSession()
  const terms = selectDonationTerms(useStore(page.activeExecutorTerms), useTxAmountCap(), decimals)
  const limits: DonateLimits = { terms: !!link.terms, maxAtomic: terms.maxAtomic }
  const flow = useScreenFlow({ limits }, (latest) =>
    openDonateChoiceFlow({ initial: donateStart(amount, decimals, start), decimals }, latest),
  )
  const s = useStore(flow.state)
  const block = donateBlock(s, limits)
  const { atomic } = s.choice
  const dollars = atomic === undefined ? undefined : atomicDollars(atomic, decimals)
  return (
    <DonatePage
      link={link}
      decimals={decimals}
      state={s}
      maxAtomic={terms.maxAtomic}
      feeAtomic={terms.feeAtomic}
      over={block === "over"}
      onPreset={flow.preset}
      onOther={flow.other}
      onAccept={flow.accept}
      action={
        <PrimaryGradientButton
          title={
            atomic === undefined
              ? shared.donate
              : fmt(shared.donateAmount, { amount: usdWhole(atomic, decimals) })
          }
          isDisabled={block !== undefined}
          onClick={flow.choose}
        />
      }
    >
      {s.confirming && dollars !== undefined && (
        <Modal variant="bare" label={copy.title} onClose={flow.close}>
          <div className={common.sheet}>
            <h2 className={common.sheetTitle}>{copy.title}</h2>
            <div className={styles.actions}>
              <PrimaryGradientButton title={copy.logIn} onClick={() => onLogIn(dollars)} />
              <PrimaryGradientButton
                title={copy.create}
                buttonStyle="dark"
                onClick={() => onCreate(dollars)}
              />
            </div>
          </div>
        </Modal>
      )}
    </DonatePage>
  )
}

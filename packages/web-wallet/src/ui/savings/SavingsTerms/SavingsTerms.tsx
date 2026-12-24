import { Fragment } from "react"
import { TextLink } from "@obsidion/web-ds"
import { calendarDateLabel } from "@obsidion/wallet-features/dateLabels"
import type { HoldingWords } from "../../../config/env"
import { fmt, fmtNodes } from "../../../lib/fmt"
import copy from "@obsidion/wallet-features/savings/SavingsTerms/SavingsTerms.copy"
import { TermsAccept } from "../../parts/TermsAccept/TermsAccept"

/** Where zk.money's own terms live. */
const ZK_MONEY_TERMS = "https://docs.zk.money/terms"

const link = (href: string, text: string) => (
  <TextLink href={href} inline>
    {text}
  </TextLink>
)

/** "A", "A and B", "A, B and C". */
const linkList = (terms: HoldingWords["terms"]) =>
  terms.map(({ label, url }, i) => (
    <Fragment key={url}>
      {i === 0 ? "" : i === terms.length - 1 ? copy.and : copy.comma}
      {link(url, label)}
    </Fragment>
  ))

/**
 * The acceptance a move into Savings needs before it can be confirmed: our terms and those of the
 * vault's provider, from the profile's words for it, and one box. The box hides once the account
 * `remembered` accepting them; the terms still show. `updated` is the date of the provider's new
 * terms, when the account accepted earlier ones.
 */
export function SavingsTermsAccept({
  words,
  remembered,
  updated,
  accepted,
  onChange,
}: {
  words: HoldingWords
  remembered: boolean
  updated?: string
  accepted: boolean
  onChange: (accepted: boolean) => void
}) {
  const zkMoney = link(ZK_MONEY_TERMS, copy.termsOfUse)
  return (
    <TermsAccept
      testId="savings-terms"
      terms={fmtNodes(copy.terms, {
        zkMoney,
        provider: words.provider,
        providerTerms: linkList(words.terms),
      })}
      notice={
        updated && fmt(copy.updated, { provider: words.provider, date: calendarDateLabel(updated) })
      }
      accept={copy.accept}
      remembered={remembered}
      accepted={accepted}
      onChange={onChange}
    />
  )
}

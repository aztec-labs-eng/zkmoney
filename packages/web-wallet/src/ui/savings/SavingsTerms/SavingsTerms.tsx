import { Fragment } from "react"
import { TextLink } from "@obsidion/web-ds"
import type { HoldingWords } from "../../../config/env"
import { fmtNodes } from "../../../lib/fmt"
import copy from "@obsidion/wallet-features/savings/SavingsTerms/SavingsTerms.copy"
import { TermsAccept } from "../../parts/TermsAccept/TermsAccept"

const ZK_MONEY_TERMS = "https://docs.zk.money/terms"

const link = (href: string, text: string) => (
  <TextLink href={href} inline>
    {text}
  </TextLink>
)

const linkList = (terms: HoldingWords["terms"]) =>
  terms.map(({ label, url }, i) => (
    <Fragment key={url}>
      {i === 0 ? "" : i === terms.length - 1 ? copy.and : copy.comma}
      {link(url, label)}
    </Fragment>
  ))

export function SavingsTermsAccept({
  words,
  remembered,
  accepted,
  onChange,
}: {
  words: HoldingWords
  remembered: boolean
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
      accept={copy.accept}
      remembered={remembered}
      accepted={accepted}
      onChange={onChange}
    />
  )
}

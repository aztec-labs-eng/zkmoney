/**
 * 5 · Done (Figma 389:31770 / 409:35096), W8 (409:37205 / 424:2891) and F1 Done (392:3292 /
 * 424:3380): the check badge, a title, a line, and the way on.
 */
import { PrimaryGradientButton } from "@obsidion/web-ds"
import doneBadge from "../../assets/cutover/done-badge.png"
import { upgradeDoneCopy, withdrawDoneCopy } from "./cutoverCopy"
import {
  CutoverPage,
  DetailsCard,
  Eyebrow,
  Lead,
  Pills,
  TextButton,
  Title,
  type CutoverAccount,
} from "./parts"
import { FEATURE_PILLS } from "./ChooseScreen"

const UNLOCKED_PILLS = [...FEATURE_PILLS, { icon: "megaphone", label: upgradeDoneCopy.pills[3]! }]

function Hero() {
  return (
    <span className="ww-cutover__hero" aria-hidden>
      <img src={doneBadge} alt="" />
    </span>
  )
}

export function UpgradeDoneScreen({
  account,
  total,
  spendable,
  savings,
  onContinue,
}: {
  account: CutoverAccount
  total: string
  spendable: string
  savings: string
  onContinue: () => void
}) {
  return (
    <CutoverPage account={account} testId="cutover-upgrade-done" center>
      <Hero />
      <div className="ww-cutover__intro">
        <Title>{upgradeDoneCopy.title}</Title>
        <Lead>{upgradeDoneCopy.body(total)}</Lead>
      </div>
      <DetailsCard
        rows={[
          { label: "Spendable", value: spendable },
          { label: "Savings", value: savings },
        ]}
      />
      <div className="ww-cutover__intro">
        <Eyebrow>{upgradeDoneCopy.unlocked}</Eyebrow>
        <Pills items={UNLOCKED_PILLS} />
      </div>
      <PrimaryGradientButton
        title={upgradeDoneCopy.button}
        trailingIcon="arrow-right"
        testId="cutover-go-to-wallet"
        onClick={onContinue}
      />
    </CutoverPage>
  )
}

export function WithdrawDoneScreen({
  account,
  amount,
  wallet,
  address,
  txUrl,
  onBack,
}: {
  account: CutoverAccount
  amount: string
  /** Where the funds landed: the wallet's name, or "your wallet". */
  wallet: string
  /** The short address. */
  address: string
  txUrl?: string
  onBack: () => void
}) {
  return (
    <CutoverPage account={account} testId="cutover-withdraw-done" center>
      <Hero />
      <div className="ww-cutover__intro">
        <Title>{withdrawDoneCopy.title}</Title>
        <Lead>{withdrawDoneCopy.body(amount, wallet, address, account.tag)}</Lead>
      </div>
      <div className="ww-cutover__actions">
        <PrimaryGradientButton
          title={withdrawDoneCopy.view}
          isDisabled={!txUrl}
          testId="cutover-view-tx"
          onClick={() => txUrl && window.open(txUrl, "_blank", "noopener")}
        />
        <TextButton testId="cutover-back" onClick={onBack}>
          {withdrawDoneCopy.back}
        </TextButton>
      </div>
    </CutoverPage>
  )
}

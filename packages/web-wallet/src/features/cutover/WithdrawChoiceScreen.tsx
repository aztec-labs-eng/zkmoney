/**
 * W2, how the funds leave (Figma 394:2165 / 426:1941), with E1 while v6 has no proven epoch
 * (400:1940) and E3 when the balance is under the zk.money fee (398:2009).
 */
import { useState } from "react"
import { Icon, PrimaryGradientButton } from "@obsidion/web-ds"
import { withdrawChoiceCopy as copy } from "./cutoverCopy"
import {
  Badge,
  CutoverPage,
  Eyebrow,
  Fact,
  Lead,
  TextButton,
  Title,
  type CutoverAccount,
} from "./parts"

export type WithdrawRoute = "zk-money" | "wallet"

/** Why the zk.money route is closed, or open. */
export type ZkMoneyRouteState = "open" | "waiting" | "low"

function Option({
  selected,
  disabled,
  title,
  body,
  value,
  valueTone,
  onSelect,
  testId,
}: {
  selected: boolean
  disabled?: boolean
  title: string
  body: string
  value: string
  valueTone?: "active"
  onSelect: () => void
  testId: string
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      aria-disabled={disabled || undefined}
      disabled={disabled}
      className="zkm-btn-reset ww-cutover__option"
      data-testid={testId}
      onClick={onSelect}
    >
      <span className="ww-cutover__radio" aria-hidden />
      <span className="ww-cutover__option-text">
        <b>{title}</b>
        <span>{body}</span>
        <small data-tone={valueTone}>{value}</small>
      </span>
    </button>
  )
}

export function WithdrawChoiceScreen({
  account,
  balance,
  zkMoney,
  zkMoneyFee,
  zkMoneyReceive,
  walletFee,
  opensAt,
  upgradeOpen,
  onBack,
  onContinue,
  onUpgrade,
}: {
  account: CutoverAccount
  /** Everything that leaves, "$3,371.12". */
  balance: string
  zkMoney: ZkMoneyRouteState
  /** "$0.35". */
  zkMoneyFee: string
  /** The balance less the fee. */
  zkMoneyReceive: string
  /** "$1.65". */
  walletFee: string
  /** When v6 opens, "13:00 UTC". */
  opensAt: string
  upgradeOpen: boolean
  onBack: () => void
  onContinue: (route: WithdrawRoute) => void
  onUpgrade: () => void
}) {
  const [route, setRoute] = useState<WithdrawRoute>(zkMoney === "open" ? "zk-money" : "wallet")
  const low = zkMoney === "low"
  return (
    <CutoverPage
      account={account}
      onBack={onBack}
      testId="cutover-withdraw-choice"
      footer={
        <div className="ww-cutover__actions">
          <PrimaryGradientButton
            title={copy.continue}
            testId="cutover-continue"
            onClick={() => onContinue(route)}
          />
          <TextButton disabled={!upgradeOpen} testId="cutover-upgrade-instead" onClick={onUpgrade}>
            {copy.upgrade}
          </TextButton>
        </div>
      }
    >
      <div className="ww-cutover__intro">
        <Badge icon="logout" />
        <Eyebrow>{copy.eyebrow}</Eyebrow>
        <Title>{copy.title}</Title>
        <Lead>{low ? copy.lowBody(balance, zkMoneyFee) : copy.body}</Lead>
      </div>
      <div role="radiogroup" aria-label={copy.title} className="ww-cutover__actions">
        <Option
          testId="cutover-route-zk-money"
          selected={route === "zk-money"}
          disabled={zkMoney !== "open"}
          title={copy.zkMoney.title}
          body={
            zkMoney === "waiting"
              ? copy.zkMoney.waitingBody(opensAt)
              : low
              ? copy.zkMoney.lowBody(zkMoneyFee)
              : copy.zkMoney.body(zkMoneyFee)
          }
          value={
            zkMoney === "waiting"
              ? copy.zkMoney.waiting
              : low
              ? copy.zkMoney.low(zkMoneyFee, balance)
              : copy.zkMoney.value(zkMoneyReceive)
          }
          valueTone="active"
          onSelect={() => setRoute("zk-money")}
        />
        <Option
          testId="cutover-route-wallet"
          selected={route === "wallet"}
          title={copy.wallet.title}
          body={low ? copy.wallet.lowBody(walletFee, balance) : copy.wallet.body(walletFee)}
          value={copy.wallet.value(balance)}
          valueTone={zkMoney === "open" ? undefined : "active"}
          onSelect={() => setRoute("wallet")}
        />
      </div>
      {zkMoney === "open" ? (
        <p className="ww-cutover__why">
          <Icon name="info-circle" size={16} />
          <span>{copy.why}</span>
        </p>
      ) : zkMoney === "waiting" ? (
        <Fact>{copy.free}</Fact>
      ) : null}
    </CutoverPage>
  )
}

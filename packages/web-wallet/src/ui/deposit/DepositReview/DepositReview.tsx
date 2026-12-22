import type { ReactNode } from "react"
import { GradientText, PrimaryGradientButton } from "@obsidion/web-ds"
import { fmt } from "../../../lib/fmt"
import flowStyles from "../../parts/flow/flow.module.css"
import { Hops, MoveReview, type MoveHop, type MoveRoute } from "../../parts/MoveReview/MoveReview"
import { WalletCallout } from "../WalletCallout/WalletCallout"
import copy from "@obsidion/wallet-features/deposit/DepositReview/DepositReview.copy"

export interface DepositReviewProps {
  icon: ReactNode
  title: string
  from: string
  to: string
  toDetail?: string
  token: readonly MoveHop[]
  send: string
  receive: string
  feeUsd: string
  feeInfo?: ReactNode
  totalUsd: string
  network: MoveRoute
  callout?: string
  notices?: ReactNode
  button: {
    title: string
    loading: boolean
    disabled?: boolean
    onClick: () => void
    testId?: string
  }
}

export function DepositReview(props: DepositReviewProps) {
  const { button } = props
  return (
    <>
      <div className="ww-deposit-sheet__head ww-deposit-sheet__head--tight">
        {props.icon}
        <GradientText size={24} weight={700} className={flowStyles.headTitle}>
          {props.title}
        </GradientText>
        <p className="ww-deposit-sheet__sub--sm">{props.from}</p>
      </div>
      <MoveReview
        to={props.to}
        toDetail={props.toDetail}
        token={
          <>
            <Hops hops={props.token} />
          </>
        }
        send={props.send}
        receive={fmt(copy.receive, { amount: props.receive })}
        feeLabel={copy.fee}
        fee={props.feeUsd}
        feeInfo={props.feeInfo}
        total={props.totalUsd}
        network={props.network}
      />
      {props.callout && <WalletCallout text={props.callout} />}
      {props.notices}
      <PrimaryGradientButton
        title={button.title}
        testId={button.testId}
        isLoading={button.loading}
        isDisabled={button.disabled}
        onClick={button.onClick}
        className="ww-deposit-sheet__cta"
      />
    </>
  )
}

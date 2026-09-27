import { GradientText, TopNavIconButton } from "@obsidion/web-ds"
import { useBack } from "../../ui/hooks"

/** The withdraw screens' title row: the title centered, a back arrow to the step before it. */
export function WithdrawHead({ backTo }: { backTo: string }) {
  const back = useBack(backTo)
  return (
    <div className="ww-withdraw__head ww-modal__head">
      <span className="ww-modal__head-slot">
        <TopNavIconButton icon="arrow-left" ariaLabel="Back" onClick={back} />
      </span>
      <span className="ww-modal__head-title">
        <GradientText size={24} weight={700}>
          Withdraw
        </GradientText>
      </span>
    </div>
  )
}

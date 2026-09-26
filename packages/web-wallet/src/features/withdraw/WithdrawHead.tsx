import { GradientText, Icon } from "@obsidion/web-ds"
import { useBack } from "../../ui/hooks"

/** The withdraw screens' title row: the title centered, a back arrow to the step before it. */
export function WithdrawHead({ backTo }: { backTo: string }) {
  const back = useBack(backTo)
  return (
    <div className="ww-withdraw__head">
      <button
        type="button"
        className="zkm-btn-reset zkm-pressable ww-withdraw__back"
        aria-label="Back"
        onClick={back}
      >
        <span className="zkm-glass-circle zkm-glass-circle--faint ww-withdraw__back-disc">
          <Icon name="arrow-left" size={20} color="#fff" />
        </span>
      </button>
      <GradientText size={24} weight={700}>
        Withdraw
      </GradientText>
    </div>
  )
}

import { useNavigate } from "react-router-dom"
import { GradientText, Icon, PrimaryGradientButton } from "@obsidion/web-ds"
import { ActivityListSkeleton } from "../../../ui/Skeletons"
import { PotRow } from "../PotRow/PotRow"
import { usePotList } from "../usePot"
import shared from "../pots.module.css"
import copy from "./PotsScreen.copy"
import styles from "./PotsScreen.module.css"

/** Every pot this account made or joined, each with what it holds now. */
export function PotsScreen() {
  const navigate = useNavigate()
  const { pots, loaded } = usePotList()
  const start = () => navigate("/pots/new")

  return (
    <div className={`ww-panel ${shared.page}`}>
      <div className={`ww-panel__head ${styles.head}`}>
        <GradientText size={24} weight={700} className={styles.title}>
          {copy.title}
        </GradientText>
        {pots.length > 0 && (
          <button
            type="button"
            className={`zkm-btn-reset zkm-pressable ${styles.new}`}
            onClick={start}
            data-testid="pot-new"
          >
            <Icon name="plus" size={16} color="#fff" />
            {copy.newPot}
          </button>
        )}
      </div>
      {!loaded && <ActivityListSkeleton rows={2} />}
      {loaded && pots.length === 0 && (
        <div className={`ww-empty ${styles.empty}`}>
          <span className={styles.emptyArt} aria-hidden>
            <Icon name="coins" size={36} color="#fff" />
          </span>
          <GradientText size={18} weight={700}>
            {copy.emptyTitle}
          </GradientText>
          <span>{copy.emptyBody}</span>
          <PrimaryGradientButton
            title={copy.start}
            className={styles.emptyButton}
            onClick={start}
            testId="pot-start"
          />
        </div>
      )}
      {pots.length > 0 && (
        <div className={`ww-panel__scroll ${styles.list}`}>
          {pots.map((record) => (
            <PotRow key={record.address} record={record} />
          ))}
        </div>
      )}
    </div>
  )
}

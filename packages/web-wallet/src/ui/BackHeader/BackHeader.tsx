import { GradientText, TopNavIconButton } from "@obsidion/web-ds"
import { PhoneIcon } from "../PhoneIcon"
import { useBack } from "../hooks"
import { usePhoneLayout } from "../usePhoneLayout"
import copy from "./BackHeader.copy"
import styles from "./BackHeader.module.css"

/** A screen's head: the title, and back to `fallback` when there is no history. */
export function BackHeader({ title, fallback }: { title: string; fallback: string }) {
  const phone = usePhoneLayout()
  const back = useBack(fallback)
  return (
    <div className={`ww-panel__head ${styles.head}`}>
      {phone ? (
        <button
          type="button"
          className="zkm-btn-reset zkm-pressable"
          aria-label={copy.back}
          onClick={back}
        >
          <span className={`zkm-glass-circle zkm-glass-circle--faint ${styles.disc}`}>
            <PhoneIcon name="arrow-left" size={24} color="#fff" />
          </span>
        </button>
      ) : (
        <TopNavIconButton icon="arrow-left" ariaLabel={copy.back} onClick={back} />
      )}
      <GradientText size={24} weight={700} className={styles.title}>
        {title}
      </GradientText>
    </div>
  )
}

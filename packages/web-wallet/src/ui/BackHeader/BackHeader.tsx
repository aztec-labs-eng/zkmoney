import type { ReactNode } from "react"
import { GradientText, TopNavIconButton } from "@obsidion/web-ds"
import { PhoneIcon } from "../../../ui/PhoneIcon"
import { useBack } from "../../../ui/hooks"
import { usePhoneLayout } from "../../../ui/usePhoneLayout"
import copy from "./PotHeader.copy"
import styles from "./PotHeader.module.css"

/** A pot screen's head: back to `fallback` when there is no history, the title, a trailing slot. */
export function PotHeader({
  title,
  fallback,
  trailing,
}: {
  title: string
  fallback: string
  trailing?: ReactNode
}) {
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
          <span className="zkm-glass-circle zkm-glass-circle--faint ww-contacts__back-disc">
            <PhoneIcon name="arrow-left" size={24} color="#fff" />
          </span>
        </button>
      ) : (
        <TopNavIconButton icon="arrow-left" ariaLabel={copy.back} onClick={back} />
      )}
      <GradientText size={24} weight={700} className={styles.title}>
        {title}
      </GradientText>
      {trailing}
    </div>
  )
}

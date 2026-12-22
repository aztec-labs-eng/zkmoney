import { Icon, PrimaryGradientButton, TextLink } from "@obsidion/web-ds"
import { PAY_PRICE } from "../../deposit/ChooseNameSheet/ChooseNameSheet"
import { TagPickSheet } from "../../registration/TagPickSheet/TagPickSheet"
import { useSession } from "../../../session/session"
import copy from "@obsidion/wallet-features/onboarding/OwnTagSheet/OwnTagSheet.copy"
import styles from "./OwnTagSheet.module.css"

export function OwnTagSheet(props: {
  onClose: () => void
  onPick: (name: string) => Promise<void>
  free: boolean
  submitLabel: string
  onVerify?: () => void
  onLogIn?: () => void
  current?: string
}) {
  const { signup } = useSession()
  return (
    <TagPickSheet
      flow={{ screen: "activation", current: props.current, signup }}
      className={`ww-deposit-warning ww-deposit-sheet ${styles.sheet}`}
      label={copy.label}
      art={
        <span className={`zkm-on-brand ${styles.icon}`}>
          <Icon name="user-search" size={32} color="#fff" />
        </span>
      }
      title={
        <>
          {copy.title.lead}
          <br />
          {copy.title.tag}
        </>
      }
      fieldLabel={copy.tagLabel}
      input={{ label: copy.tagLabel, placeholder: copy.tagPlaceholder }}
      adornment={() => (
        <>
          <span>{copy.domain}</span>
          <b
            className={props.free ? `zkm-on-brand ${styles.price}` : styles.price}
            data-free={props.free || undefined}
          >
            {props.free ? copy.free : PAY_PRICE}
          </b>
        </>
      )}
      onClose={props.onClose}
    >
      {({ available, busy, pick, dimmed, explain }) => (
        <>
          <PrimaryGradientButton
            title={props.submitLabel}
            testId="own-tag-sign-up"
            isDisabled={!available && !dimmed}
            isDimmed={dimmed}
            isLoading={busy}
            onClick={() => (dimmed ? explain() : void pick(props.onPick))}
          />
          {props.onVerify && !props.free && (
            <p className="ww-invite-modal-foot">
              {copy.usedBefore}{" "}
              <TextLink testId="own-tag-verify" disabled={busy} onClick={props.onVerify} inline>
                {copy.verify}
              </TextLink>
            </p>
          )}
          {props.onLogIn && (
            <p className="ww-invite-modal-foot">
              {copy.haveAccount}{" "}
              <TextLink disabled={busy} onClick={props.onLogIn} inline gradient>
                {copy.signIn}
              </TextLink>
            </p>
          )}
        </>
      )}
    </TagPickSheet>
  )
}

import { useRef, useState } from "react"
import { CardArt, Icon, PrimaryGradientButton, StepTracker, TextField } from "@obsidion/web-ds"
import { useStore } from "@obsidion/front-core/react"
import { WAITLIST_REGIONS, type CardPage, type WaitlistRegion } from "@obsidion/front-core"
import type { CardFlow } from "@obsidion/wallet-features/flows/card/cardFlow"
import { fmt } from "@obsidion/wallet-features/fmt"
import { waitlistRegionOf } from "@obsidion/wallet-features/card/cardView"
import copy from "@obsidion/wallet-features/card/card.copy"
import { errorMessage } from "../../../errors/catalog"
import { GradientQrCard } from "../../parts/GradientQrCard"
import { Modal } from "../../parts/Modal"
import type { PickerItem } from "../../parts/PickerList/PickerList"
import { PickerMenu } from "../../parts/PickerMenu/PickerMenu"
import { usePhoneLayout } from "../../parts/usePhoneLayout"
import { COUNTRIES, countryFlag, countryName } from "./countries"
import styles from "../card.module.css"

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const E164 = /^\+[1-9]\d{6,14}$/

/** A promise or a fact, after a green tick. */
export function CheckLine({ children }: { children: string }) {
  return (
    <div className={styles.check}>
      <Icon name="check" size={16} />
      <span>{children}</span>
    </div>
  )
}

/** The card art before a card exists: the number line all masked. */
export function BlankCardArt() {
  return (
    <CardArt
      className={styles.art}
      brand={copy.cardArt.brand}
      number="•••• •••• •••• ••••"
      footLeft={copy.cardArt.virtual}
      footRight={copy.cardArt.network}
    />
  )
}

/** The country check, the waitlist and the application, up to its send. */
export function CardApply({ card, flow }: { card: CardPage; flow: CardFlow }) {
  const s = useStore(flow.state)
  const failure = (task: string) =>
    s.failure?.task === task ? (
      <p className={styles.error} role="alert" data-testid="card-error">
        {errorMessage(s.failure.error)}
      </p>
    ) : null
  const eligibility = s.eligibility
  return (
    <>
      {s.step === "country" && (
        <div className={styles.column} data-testid="card-country">
          <BlankCardArt />
          <h3 className={styles.heading}>{copy.country.heading}</h3>
          <p className={styles.body}>{copy.country.body}</p>
          <CountryPicker value={s.country} onPick={flow.pick} />
          {failure("check")}
          <PrimaryGradientButton
            title={copy.country.check}
            testId="card-check"
            isDisabled={!s.country}
            isLoading={s.busy === "check"}
            onClick={() => void flow.check()}
          />
        </div>
      )}
      {s.step === "result" && eligibility?.supported && (
        <div className={styles.column} data-testid="card-supported">
          <BlankCardArt />
          <h3 className={styles.heading}>
            {fmt(copy.supported.heading, { country: countryName(eligibility.country) })}
          </h3>
          <div className={styles.box}>
            {copy.supported.points.map((point) => (
              <CheckLine key={point}>{point}</CheckLine>
            ))}
          </div>
          <p className={styles.small}>{copy.supported.note}</p>
          <PrimaryGradientButton
            title={copy.supported.start}
            testId="card-start"
            onClick={() => flow.go("steps")}
          />
        </div>
      )}
      {s.step === "result" && eligibility && !eligibility.supported && (
        <Waitlist country={eligibility.country} flow={flow} />
      )}
      {s.step === "steps" && <ApplySteps flow={flow} country={s.country} />}
      {s.step === "details" && <ApplyDetails flow={flow} />}
      {s.handoff && <PhoneHandoff card={card} onClose={flow.closeHandoff} />}
    </>
  )
}

/** A choice in a field that opens its list, such as the country of residence. */
function ChoicePicker({
  label,
  items,
  value,
  placeholder,
  testId,
  up,
  onPick,
}: {
  label: string
  items: readonly PickerItem[]
  value: string | undefined
  placeholder: string
  testId: string
  /** The list opens above the field. */
  up?: boolean
  onPick: (id: string) => void
}) {
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const picked = items.find((item) => item.id === value)
  return (
    <div className={`${styles.picker} ${up ? styles.pickerUp : ""}`} ref={anchor}>
      <button
        type="button"
        ref={trigger}
        className={`zkm-pressable ${styles.pickerButton}`}
        aria-expanded={open}
        data-testid={testId}
        onClick={() => setOpen((was) => !was)}
      >
        {picked?.icon}
        <span>{picked?.title ?? placeholder}</span>
        <Icon name="chevron-down" size={18} />
      </button>
      {open && (
        <PickerMenu
          anchor={anchor}
          trigger={trigger}
          onDismiss={() => setOpen(false)}
          label={label}
          items={items}
          selected={value}
          onPick={(id) => {
            setOpen(false)
            onPick(id)
          }}
        />
      )}
    </div>
  )
}

const COUNTRY_ITEMS: readonly PickerItem[] = COUNTRIES.map((code) => ({
  id: code,
  icon: <span>{countryFlag(code)}</span>,
  title: countryName(code),
}))

/** The country of residence, as a field that opens the list of countries. */
function CountryPicker({
  value,
  onPick,
}: {
  value: string | undefined
  onPick: (country: string) => void
}) {
  return (
    <ChoicePicker
      label={copy.country.list}
      items={COUNTRY_ITEMS}
      value={value}
      placeholder={copy.country.label}
      testId="card-country-picker"
      up
      onPick={onPick}
    />
  )
}

const REGION_ITEMS: readonly PickerItem[] = WAITLIST_REGIONS.map((region) => ({
  id: region,
  icon: null,
  title: copy.unsupported.regionNames[region],
}))

function Waitlist({ country, flow }: { country: string; flow: CardFlow }) {
  const s = useStore(flow.state)
  const [email, setEmail] = useState("")
  const [region, setRegion] = useState<WaitlistRegion>(waitlistRegionOf(country))
  const valid = EMAIL.test(email.trim())
  return (
    <div className={styles.column} data-testid="card-unsupported">
      <h3 className={styles.heading}>
        {fmt(copy.unsupported.heading, { country: countryName(country) })}
      </h3>
      <p className={styles.body}>{copy.unsupported.body}</p>
      <TextField
        label={copy.unsupported.email}
        placeholder={copy.unsupported.emailPlaceholder}
        type="email"
        inputMode="email"
        value={email}
        onChange={setEmail}
        error={email && !valid ? copy.unsupported.emailInvalid : undefined}
      />
      <p className={styles.label}>{copy.unsupported.region}</p>
      <ChoicePicker
        label={copy.unsupported.regions}
        items={REGION_ITEMS}
        value={region}
        placeholder={copy.unsupported.region}
        testId="card-region-picker"
        onPick={(id) => setRegion(WAITLIST_REGIONS.find((r) => r === id) ?? region)}
      />
      <p className={styles.small}>
        {copy.unsupported.termsBefore}
        <u>{copy.unsupported.terms}</u>
        {copy.unsupported.termsAnd}
        <u>{copy.unsupported.privacy}</u>
        {copy.unsupported.termsAfter}
      </p>
      {s.failure?.task === "waitlist" && (
        <p className={styles.error} role="alert">
          {errorMessage(s.failure.error)}
        </p>
      )}
      {s.joined ? (
        <div className={styles.banner} role="status" data-testid="card-joined">
          {copy.unsupported.joined}
        </div>
      ) : (
        <PrimaryGradientButton
          title={copy.unsupported.join}
          testId="card-join"
          isDisabled={!valid}
          isLoading={s.busy === "waitlist"}
          onClick={() => void flow.joinWaitlist(email.trim(), region)}
        />
      )}
      <PrimaryGradientButton
        title={copy.unsupported.another}
        buttonStyle="secondary"
        onClick={() => flow.go("country")}
      />
    </div>
  )
}

function ApplySteps({ flow, country }: { flow: CardFlow; country: string | undefined }) {
  const s = useStore(flow.state)
  const phone = usePhoneLayout()
  return (
    <div className={styles.column} data-testid="card-steps">
      <StepTracker
        label={copy.apply.title}
        progress={fmt(copy.apply.progress, { step: 2 })}
        steps={[
          {
            label: copy.apply.country,
            detail: country && countryName(country),
            state: "done",
          },
          {
            label: copy.apply.verify,
            detail: copy.apply.verifyDetail,
            state: "current",
            failed: s.failure?.task === "verify",
          },
          { label: copy.apply.address, detail: copy.apply.addressDetail, state: "todo" },
          { label: copy.apply.approval, detail: copy.apply.approvalDetail, state: "todo" },
        ]}
      />
      <div className={styles.box}>
        <p className={styles.small}>{copy.apply.privacy}</p>
      </div>
      {s.failure?.task === "verify" && (
        <p className={styles.error} role="alert">
          {errorMessage(s.failure.error)}
        </p>
      )}
      <PrimaryGradientButton
        title={copy.apply.openZkPassport}
        testId="card-verify"
        isLoading={s.busy === "verify"}
        onClick={() => void flow.verify(phone)}
      />
      <PrimaryGradientButton
        title={copy.back}
        buttonStyle="secondary"
        onClick={() => flow.go("result")}
      />
    </div>
  )
}

function ApplyDetails({ flow }: { flow: CardFlow }) {
  const s = useStore(flow.state)
  const [street, setStreet] = useState("")
  const [town, setTown] = useState("")
  const [postCode, setPostCode] = useState("")
  const [email, setEmail] = useState("")
  const [phone, setPhone] = useState("")
  const phoneNumber = phone.replace(/[\s()-]/g, "")
  const phoneValid = E164.test(phoneNumber)
  const emailValid = EMAIL.test(email.trim())
  const valid = !!street.trim() && !!town.trim() && emailValid && phoneValid && !!s.country
  return (
    <div className={styles.column} data-testid="card-details">
      <div className={styles.banner}>
        <Icon name="check" size={16} />
        {copy.details.verified}
      </div>
      <p className={styles.label}>{copy.details.address}</p>
      <TextField placeholder={copy.details.street} value={street} onChange={setStreet} />
      <TextField placeholder={copy.details.town} value={town} onChange={setTown} />
      <TextField placeholder={copy.details.postCode} value={postCode} onChange={setPostCode} />
      <TextField
        label={copy.details.email}
        type="email"
        inputMode="email"
        value={email}
        onChange={setEmail}
        error={email && !emailValid ? copy.unsupported.emailInvalid : undefined}
      />
      <TextField
        label={copy.details.phone}
        placeholder={copy.details.phonePlaceholder}
        inputMode="tel"
        value={phone}
        onChange={setPhone}
        error={phone && !phoneValid ? copy.details.phoneInvalid : undefined}
      />
      {s.submitted && (
        <p className={styles.small} role="status" data-testid="card-submitted">
          {copy.details.submitted}
        </p>
      )}
      {s.failure?.task === "apply" && (
        <p className={styles.error} role="alert" data-testid="card-error">
          {errorMessage(s.failure.error)}
        </p>
      )}
      <PrimaryGradientButton
        title={copy.details.submit}
        testId="card-submit"
        isDisabled={!valid || s.submitted === true}
        isLoading={s.busy === "apply" || s.submitted === true}
        onClick={() =>
          s.country &&
          void flow.submit({
            address: {
              country: s.country,
              town: town.trim(),
              formattedAddress: [street.trim(), town.trim(), postCode.trim()]
                .filter(Boolean)
                .join(", "),
              ...(postCode.trim() && { postCode: postCode.trim() }),
            },
            email: email.trim(),
            phoneNumber,
          })
        }
      />
    </div>
  )
}

/** A desktop's way to zkPassport: a code the phone opens the Card screen with. */
function PhoneHandoff({ card, onClose }: { card: CardPage; onClose: () => void }) {
  const [copied, setCopied] = useState(false)
  const link = `${window.location.origin}/card`
  // The application's poll ends the handoff once the phone sends the application.
  useStore(card.application)
  return (
    <Modal variant="create" label={copy.handoff.heading} onClose={onClose}>
      <div className={`${styles.column} ${styles.center}`} data-testid="card-handoff">
        <h2 className={styles.heading}>{copy.handoff.heading}</h2>
        <p className={styles.body}>{copy.handoff.body}</p>
        <div className={styles.qr}>
          <GradientQrCard
            payload={link}
            label={link}
            ariaLabel={copy.handoff.heading}
            copied={copied}
            onCopy={() => void navigator.clipboard.writeText(link).then(() => setCopied(true))}
          />
        </div>
        <p className={styles.small}>{copy.handoff.note}</p>
        <PrimaryGradientButton
          title={copy.handoff.cancel}
          buttonStyle="secondary"
          onClick={onClose}
        />
      </div>
    </Modal>
  )
}

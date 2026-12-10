/** "Other ways to pay": a row the page offers first, then each of the requester's own ways. */
import type { PayMethod } from "@obsidion/front-core"
import { Icon, type IconName, LogoTile } from "@obsidion/web-ds"
import { payMethodRow } from "@obsidion/wallet-features/flows/requests/payMethods"
import copy from "@obsidion/wallet-features/requests/payMethods.copy"
import { useCountryName } from "../../parts/hooks"
import { payWayLogo } from "../../payDetails/payAppLogos"

interface Way {
  icon: IconName
  /** An app's logo, shown in place of the icon. */
  logo?: string
  title: string
  body: string
  onOpen: () => void
}

const METHOD_ICON: Record<PayMethod["kind"], IconName> = {
  bank: "bank",
  app: "payments-arrows",
  crypto: "coins",
  other: "payments-arrows",
}

export function OtherWays({
  lead,
  methods,
  onOpen,
}: {
  lead?: Way
  methods: readonly PayMethod[]
  onOpen: (method: number) => void
}) {
  const countryName = useCountryName()
  if (!lead && methods.length === 0) return null
  return (
    <>
      <p className="ww-choose-name__label">{copy.otherWays}</p>
      {lead && <WayRow {...lead} />}
      {methods.map((method) => (
        <WayRow
          key={method.id}
          icon={METHOD_ICON[method.kind]}
          logo={payWayLogo(method)}
          {...payMethodRow(method, countryName)}
          onOpen={() => onOpen(method.id)}
        />
      ))}
    </>
  )
}

function WayRow({ icon, logo, title, body, onOpen }: Way) {
  return (
    <button
      type="button"
      className="zkm-btn-reset zkm-pressable ww-deposit__connect ww-paymethod"
      onClick={onOpen}
    >
      {logo ? (
        <LogoTile name={title} src={logo} size={48} />
      ) : (
        <span className="ww-deposit__connect-icon">
          <Icon name={icon} size={24} color="#fff" />
        </span>
      )}
      <span className="ww-deposit__connect-text">
        <b>{title}</b>
        <span>{body}</span>
      </span>
      <Icon name="chevron-right" size={16} color="var(--text-secondary)" />
    </button>
  )
}

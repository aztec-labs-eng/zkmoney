/** "Other ways to pay": the rows the page offers first, then each of the requester's own ways. */
import type { ReactNode } from "react"
import type { PayMethod } from "@obsidion/front-core"
import { Icon, type IconName, LogoTile, PayOptionRow } from "@obsidion/web-ds"
import { payMethodRow } from "@obsidion/wallet-features/flows/requests/payMethods"
import copy from "@obsidion/wallet-features/requests/payMethods.copy"
import { useCountryName } from "../../parts/hooks"
import { payWayLogo } from "../../parts/payAppLogos"
import styles from "./OtherWays.module.css"

interface Way {
  icon: IconName
  title: string
  body: string
  onOpen: () => void
}

const METHOD_ICON: Record<PayMethod["kind"], IconName> = {
  bank: "bank",
  app: "payments-arrows",
  crypto: "crypto-wallet",
  other: "payments-arrows",
}

const tile = (icon: IconName) => <Icon name={icon} size={20} color="var(--text-primary)" />

export function OtherWays({
  lead,
  first,
  methods,
  onOpen,
}: {
  lead?: Way
  /** Rows of the page's own, under the heading and before the requester's ways. */
  first?: ReactNode
  methods: readonly PayMethod[]
  onOpen: (method: number) => void
}) {
  const countryName = useCountryName()
  if (!lead && !first && methods.length === 0) return null
  return (
    <>
      <p className={styles.heading}>{copy.otherWays}</p>
      {lead && (
        <PayOptionRow
          icon={tile(lead.icon)}
          title={lead.title}
          subtitle={lead.body}
          onClick={lead.onOpen}
        />
      )}
      {first}
      {methods.map((method) => {
        const { title, body } = payMethodRow(method, countryName)
        const logo = payWayLogo(method)
        return (
          <PayOptionRow
            key={method.id}
            icon={
              logo ? <LogoTile name={title} src={logo} size={40} /> : tile(METHOD_ICON[method.kind])
            }
            title={title}
            subtitle={body}
            onClick={() => onOpen(method.id)}
          />
        )
      })}
    </>
  )
}

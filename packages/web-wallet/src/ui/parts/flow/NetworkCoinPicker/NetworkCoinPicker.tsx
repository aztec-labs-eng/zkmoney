import { useState } from "react"
import { Icon } from "@obsidion/web-ds"
import type { ReactNode } from "react"
import { fmt } from "../../../../lib/fmt"
import { ChainIcon } from "../../ChainIcon/ChainIcon"
import { PickerList } from "../../PickerList/PickerList"
import { usePhoneLayout } from "../../usePhoneLayout"
import { FlowCard } from "../FlowCard/FlowCard"
import flowStyles from "../flow.module.css"
import copy from "./NetworkCoinPicker.copy"
import styles from "./NetworkCoinPicker.module.css"

/** Longer coin lists get a search box on the phone. */
const PHONE_COIN_SEARCH = 6

export interface PickerNetwork {
  chainId: number
  name: string
  /** About how long a deposit on it takes, such as "About 7 min"; none where nothing estimates it. */
  eta?: string
}

export interface Coin {
  symbol: string
  label?: string
  name: string
  icon: ReactNode
  comingSoon?: boolean
  /** The row's right side, such as a balance. */
  trailing?: ReactNode
}

/**
 * The flow's network and coin step: networks beside the shown network's coins, or on a phone the
 * networks, then the coins of the one tapped. Remount it to start again from `current`.
 */
export function NetworkCoinPicker({
  title,
  titleAside,
  networks,
  coinsOn,
  current,
  onPick,
  onBack,
  onClose,
  selected,
  networkRow = false,
  testIdPrefix = "deposit",
}: {
  title: string
  titleAside?: ReactNode
  /** At least one. */
  networks: readonly PickerNetwork[]
  coinsOn: (chainId: number) => Coin[]
  /** The network it opens on; no coin starts picked. */
  current: { chainId: number }
  onPick: (chainId: number, symbol: string) => void
  /** Leaves the picker; on a phone the coins go back to the networks first. */
  onBack?: () => void
  /** Closes the whole flow. */
  onClose: () => void
  /** The coin that carries the check, on the network it opens on. */
  selected?: string
  /**
   * On a phone, open on the coins under the shown network's row, whose Change opens the networks,
   * in place of opening on the networks.
   */
  networkRow?: boolean
  testIdPrefix?: string
}) {
  const phone = usePhoneLayout()
  const [pickChain, setPickChain] = useState<number | null>(null)
  const [phoneCoins, setPhoneCoins] = useState(networkRow)
  // The phone's networks and coins views swap with a fade; the first one arrives with the picker.
  const [swapped, setSwapped] = useState(false)

  const currentNetwork = networks.find((n) => n.chainId === current.chainId) ?? networks[0]!
  const shownChain = pickChain ?? currentNetwork.chainId
  const shownNetwork = networks.find((n) => n.chainId === shownChain) ?? currentNetwork
  const coins = coinsOn(shownChain)
  const showCoins = (next: boolean) => {
    setSwapped(true)
    setPhoneCoins(next)
  }
  const showChain = (id: number) => {
    setPickChain(id)
    if (phone) showCoins(true)
  }

  const networkList = (
    <PickerList
      inPane
      searchLabel={copy.searchNetworks}
      section={(count) => fmt(copy.networks, { count })}
      selected={String(shownChain)}
      items={networks.map((n) => ({
        id: String(n.chainId),
        icon: <ChainIcon chainId={n.chainId} name={n.name} size={40} />,
        title: n.name,
        detail: n.eta,
        testId: `${testIdPrefix}-chain-${n.chainId}`,
      }))}
      onPick={(id) => showChain(Number(id))}
    />
  )
  const coinList = (
    <PickerList
      inPane
      searchLabel={!phone || coins.length > PHONE_COIN_SEARCH ? copy.searchCoins : undefined}
      section={(count) => fmt(copy.coinsOn, { network: shownNetwork.name, count })}
      selected={shownChain === currentNetwork.chainId ? selected : undefined}
      items={coins.map((c) => ({
        id: c.symbol,
        icon: (
          <span className={`${styles.coinIcon} ww-badged`}>
            {c.icon}
            <span className={styles.coinChain}>
              <ChainIcon chainId={shownChain} name={shownNetwork.name} size={12} />
            </span>
          </span>
        ),
        title: c.name,
        tag: c.label ?? c.symbol,
        detail: shownNetwork.name,
        comingSoon: c.comingSoon,
        trailing: c.trailing,
      }))}
      onPick={(symbol) => onPick(shownChain, symbol)}
    />
  )
  return (
    <FlowCard
      label={title}
      title={title}
      titleAside={titleAside}
      onBack={phone && phoneCoins && !networkRow ? () => showCoins(false) : onBack}
      onClose={onClose}
      className={flowStyles.picker}
    >
      {phone ? (
        <div
          key={phoneCoins ? "coins" : "networks"}
          className={`${flowStyles.pane} ${swapped ? flowStyles.fade : ""}`}
        >
          {phoneCoins && networkRow && (
            <div className={styles.networkSection}>
              <span className={styles.sectionLabel}>{copy.network}</span>
              <button
                type="button"
                className={`zkm-btn-reset zkm-pressable zkm-hover ${styles.networkRow}`}
                data-testid={`${testIdPrefix}-network-change`}
                onClick={() => showCoins(false)}
              >
                <ChainIcon chainId={shownChain} name={shownNetwork.name} />
                <span className={styles.networkText}>
                  <b>{shownNetwork.name}</b>
                  {shownNetwork.eta && <small>{shownNetwork.eta}</small>}
                </span>
                <span className={styles.change}>
                  {copy.change}
                  <Icon name="chevron-down" size={14} />
                </span>
              </button>
            </div>
          )}
          {phoneCoins ? coinList : networkList}
        </div>
      ) : (
        <div className={flowStyles.panes}>
          <div className={`${flowStyles.pane} ${styles.networks}`}>{networkList}</div>
          <div className={flowStyles.pane}>{coinList}</div>
        </div>
      )}
    </FlowCard>
  )
}

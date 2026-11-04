import { useState } from "react"
import type { ReactNode } from "react"
import { fmt } from "../../lib/fmt"
import { ChainIcon } from "../ChainIcon"
import { PickerList } from "../PickerList"
import copy from "./flow.copy"
import styles from "./flow.module.css"

/** The networks shown as chips before "All networks". */
const POPULAR_NETWORKS = 6

export interface PickerNetwork {
  chainId: number
  name: string
  /** The line under the network and its coins. */
  detail: string
}

export interface Coin {
  symbol: string
  name: string
  icon: ReactNode
  comingSoon?: boolean
}

/**
 * Network chips over that network's coins, or every network behind "All networks". Remount it to
 * start again from `current`.
 */
export function NetworkCoinPicker({
  networks,
  coinsOn,
  current,
  keepsCoin,
  onPick,
  testIdPrefix = "deposit",
}: {
  /** At least one. */
  networks: readonly PickerNetwork[]
  coinsOn: (chainId: number) => Coin[]
  current: { chainId: number; symbol: string }
  /** A tap on another network that offers the current coin picks it straight away. */
  keepsCoin: boolean
  onPick: (chainId: number, symbol: string) => void
  testIdPrefix?: string
}) {
  const [pickChain, setPickChain] = useState<number | null>(null)
  const [allNetworks, setAllNetworks] = useState(false)
  // The networks and coins lists swap with a fade; the first one arrives with the picker.
  const [swapped, setSwapped] = useState(false)

  const currentNetwork = networks.find((n) => n.chainId === current.chainId) ?? networks[0]!
  const shownChain = pickChain ?? currentNetwork.chainId
  const shownNetwork = networks.find((n) => n.chainId === shownChain) ?? currentNetwork
  const chips = networks.slice(0, POPULAR_NETWORKS)
  if (!chips.some((n) => n.chainId === shownChain)) chips.push(shownNetwork)
  const showChain = (id: number) => {
    const keeps = coinsOn(id).some((c) => c.symbol === current.symbol && !c.comingSoon)
    if (keepsCoin && id !== currentNetwork.chainId && keeps) return onPick(id, current.symbol)
    if (allNetworks) setSwapped(true)
    setPickChain(id)
    setAllNetworks(false)
  }
  return (
    <>
      <div className={styles.chips} role="group" aria-label={copy.picker.network}>
        {chips.map((n) => (
          <button
            key={n.chainId}
            type="button"
            className={`zkm-btn-reset ${styles.chip}`}
            data-testid={`${testIdPrefix}-chain-${n.chainId}`}
            aria-pressed={!allNetworks && n.chainId === shownChain}
            onClick={() => showChain(n.chainId)}
          >
            <ChainIcon chainId={n.chainId} name={n.name} size={24} />
            {n.name}
          </button>
        ))}
        {networks.length > chips.length && (
          <button
            type="button"
            className={`zkm-btn-reset ${styles.chip} ${styles.more}`}
            data-testid={`${testIdPrefix}-all-networks`}
            aria-pressed={allNetworks}
            onClick={() => {
              setSwapped(true)
              setAllNetworks(!allNetworks)
            }}
          >
            {fmt(copy.picker.all, { count: networks.length })}
          </button>
        )}
      </div>
      <div
        key={allNetworks ? "networks" : "coins"}
        className={`${styles.lists} ${swapped ? styles.fade : ""}`}
      >
        {allNetworks ? (
          <PickerList
            key="networks"
            searchLabel={copy.picker.searchNetworks}
            selected={String(shownChain)}
            items={networks.map((n) => ({
              id: String(n.chainId),
              icon: <ChainIcon chainId={n.chainId} name={n.name} />,
              title: n.name,
              detail: n.detail,
            }))}
            onPick={(id) => showChain(Number(id))}
          />
        ) : (
          <PickerList
            key="coins"
            searchLabel={copy.picker.searchCoins}
            section={fmt(copy.picker.coinsOn, { network: shownNetwork.name })}
            selected={shownChain === currentNetwork.chainId ? current.symbol : undefined}
            items={coinsOn(shownChain).map((c) => ({
              id: c.symbol,
              icon: c.icon,
              title: c.name,
              tag: c.symbol,
              detail: shownNetwork.detail,
              comingSoon: c.comingSoon,
            }))}
            onPick={(symbol) => onPick(shownChain, symbol)}
          />
        )}
      </div>
    </>
  )
}

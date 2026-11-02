import { Fragment, useState, type ReactNode } from "react"
import {
  ComingSoonPill,
  GradientText,
  Icon,
  PrimaryGradientButton,
  RowChevron,
  TopNavIconButton,
} from "@obsidion/web-ds"
import { fmt } from "../../../lib/fmt"
import { ChainIcon } from "../../../ui/ChainIcon"
import { Modal, ModalSteps } from "../../../ui/Modal"
import { PickerList } from "../../../ui/PickerList"
import type { SavedL1Wallet } from "../../withdraw/WithdrawScreen"
import { tokenName } from "../../withdraw/withdrawAssets"
import type { BridgeRoute } from "../bridgeChains"
import { CoinIcon, OriginTokenIcon } from "../DepositAddressSheet"
import { DepositPrivacyDisclaimer } from "../DepositPrivacyDisclaimer"
import { mockDeposit } from "../../../dev/mockDeposit"
import type { DepositTokenOption } from "../loadDepositFacts"
import copy from "./DepositFlow.copy"
import styles from "./DepositFlow.module.css"

type Step = "select" | "method" | "privacy"
export type DepositFlowStep = Step

export type WalletKind = "fund" | "bridge"

/** What the user picked in the first step. */
export interface DepositOrigin {
  chainId: number
  symbol: string
}

/** Moves the flow from a sheet the screen hosts in it. */
export interface DepositFlowNav {
  origin: DepositOrigin
  /** Back to the first step, the picks kept. */
  restart: () => void
  /** On to the wallet that sends the picked coin. */
  toWallet: () => void
  /** The network and coin over the sheet; `locked` while a send or an address is in flight. */
  crumb: (locked: boolean) => ReactNode
  /** Opens the network and coin picker; a pick there changes the open step in place. */
  change: () => void
}

/** A sheet the screen owns, shown as the flow's current step. */
export interface DepositFlowSheet {
  key: string
  node: ReactNode
  /** Follows a new network or coin, or closes the sheet for the flow to pick the next step. */
  onOrigin?: (next: DepositOrigin) => "kept" | "closed"
}

/** Wording a payment flow swaps in for the deposit copy. */
export interface DepositFlowLabels {
  /** The first step's field and the picker's title. */
  from?: string
  /** The method row that leads to the address. */
  address?: string
  /** The L1's line in the picker. */
  l1Detail?: string
  /** Why the wallet row is off, shown in its place while it is. */
  walletBlocked?: string
}

/** The networks the picker shows as chips before "All networks". */
const POPULAR_NETWORKS = 6

interface Coin {
  symbol: string
  name: string
  icon: ReactNode
  comingSoon?: boolean
}

/**
 * One modal for every deposit: network and coin from one picker, then how to send, then the
 * address or the wallet. The address, funding and bridge sheets belong to the screen; it hands back the one that
 * is open through `sheet`, and closing it returns to the step under it.
 */
export function DepositFlow({
  l1ChainId,
  chainName,
  coins,
  token,
  settlementSymbol,
  onPickToken,
  routes,
  saved,
  startChainId,
  startSymbol,
  heading,
  labels,
  l1Note,
  fundReady,
  bridgeReady = true,
  addressReady,
  status,
  privacyRows,
  onAddress,
  onWallet,
  sheet,
  onClose,
}: {
  l1ChainId: number
  chainName: string
  /** The L1 deposit coins. */
  coins: DepositTokenOption[]
  /** The L1 coin the screen prices. */
  token: DepositTokenOption
  /** What `token` arrives as. */
  settlementSymbol: string
  onPickToken: (token: DepositTokenOption) => void
  /** The other chains, in profile order. */
  routes: BridgeRoute[]
  /** The saved wallet the flow was opened from. */
  saved?: SavedL1Wallet
  /** The network the first step starts on; the L1 when unset. */
  startChainId?: number
  /** The coin the first step starts on, where that network offers it. */
  startSymbol?: string
  /** Wording for a flow that pays rather than deposits; each falls back to the deposit copy. */
  labels?: DepositFlowLabels
  /** Replaces the first step's title. */
  heading?: ReactNode
  /** Replaces the first step's note on the L1. */
  l1Note?: ReactNode
  /** The L1 fee is known, so a wallet can fund. */
  fundReady: boolean
  /** A wallet can bridge in. */
  bridgeReady?: boolean
  /** An address can be handed out now. */
  addressReady: boolean
  /** Why no deposit can start; replaces the first step's fields. */
  status?: ReactNode
  /** The privacy step's minimum, fee and limit rows; unset, the address follows the method. */
  privacyRows?: ReactNode
  onAddress: () => void
  /** Sends from the connected wallet, connecting one first when there is none. */
  onWallet: (kind: WalletKind, saved?: SavedL1Wallet) => void
  sheet: (nav: DepositFlowNav) => DepositFlowSheet | undefined
  onClose: () => void
}) {
  // Dev `/deposit?mock=` starts at the mocked step.
  const mock = import.meta.env.DEV ? mockDeposit() : undefined
  const seeded = mock?.seed?.entry && mock
  const [history, setHistory] = useState<Step[]>(seeded?.seed?.flow ?? ["select"])
  const [chainId, setChainId] = useState(seeded?.origin.chainId ?? startChainId ?? l1ChainId)
  const [symbol, setSymbol] = useState(seeded?.origin.symbol ?? startSymbol ?? token.symbol)
  // "start" picks for the first step and moves on; "change" changes the open step in place.
  const [picking, setPicking] = useState<"start" | "change" | null>(
    seeded?.seed?.picker ? "start" : null,
  )
  const [pickChain, setPickChain] = useState<number | null>(null)
  const [allNetworks, setAllNetworks] = useState(false)
  // A list swapped inside the open picker fades; the first one arrives with the picker.
  const [swapped, setSwapped] = useState(false)

  const networks = [
    { chainId: l1ChainId, name: chainName, detail: labels?.l1Detail ?? copy.networkDetail.l1 },
    ...routes.map(({ chain }) => ({
      chainId: chain.chainId,
      name: chain.name,
      detail: fmt(copy.networkDetail.bridge, { minutes: chain.etaMinutes }),
    })),
  ]
  const coinsOn = (id: number, size = 32): Coin[] =>
    id === l1ChainId
      ? coins.map((coin) => ({
          symbol: coin.symbol,
          name: tokenName(coin.symbol),
          icon: <CoinIcon token={coin} size={size} badge={false} />,
        }))
      : (routes.find((r) => r.chain.chainId === id)?.tokens ?? []).map((t) => {
          return {
            symbol: t.symbol,
            name: tokenName(t.symbol),
            icon: <OriginTokenIcon symbol={t.symbol} coins={coins} size={size} />,
            comingSoon: t.comingSoon,
          }
        })
  const network = networks.find((n) => n.chainId === chainId) ?? networks[0]!
  const offered = coinsOn(network.chainId)
  const coin = offered.find((c) => c.symbol === symbol && !c.comingSoon) ?? offered[0]!
  const onL1 = network.chainId === l1ChainId

  /** Keeps the coin where the network offers it, else its first; an L1 coin is the screen's. */
  const pick = (nextChain: number, nextSymbol: string): DepositOrigin | undefined => {
    const list = coinsOn(nextChain).filter((c) => !c.comingSoon)
    const kept = list.find((c) => c.symbol === nextSymbol) ?? list[0]
    setChainId(nextChain)
    if (!kept) return undefined
    setSymbol(kept.symbol)
    const l1Coin = nextChain === l1ChainId && coins.find((c) => c.symbol === kept.symbol)
    if (l1Coin) onPickToken(l1Coin)
    return { chainId: nextChain, symbol: kept.symbol }
  }
  const go = (next: Step) => setHistory((h) => [...h, next])
  /** `l1` is the network about to be picked, where it is not yet the shown one. */
  const toWallet = (l1 = onL1) => onWallet(l1 ? "fund" : "bridge", saved)

  /** A pick from the crumb: the open step follows it, or the flow re-plans from the method. */
  const change = (nextChain: number, nextSymbol: string) => {
    if (nextChain === network.chainId && nextSymbol === coin.symbol) return
    const next = pick(nextChain, nextSymbol)
    if (!next) return
    // The address is on the L1 only.
    const kept = open
      ? open.onOrigin?.(next) === "kept"
      : step !== "privacy" || next.chainId === l1ChainId
    if (kept) return
    setHistory(["select", "method"])
    toWallet(next.chainId === l1ChainId)
  }
  const openPicker = (mode: "start" | "change") => {
    setPickChain(null)
    setAllNetworks(false)
    setSwapped(false)
    setPicking(mode)
  }
  const crumb = (locked: boolean) => (
    <Crumb
      network={network}
      coin={coin.symbol}
      coinIcon={coinsOn(network.chainId, 20).find((c) => c.symbol === coin.symbol)?.icon}
      locked={locked}
      onOpen={() => openPicker("change")}
    />
  )

  const nav: DepositFlowNav = {
    origin: { chainId: network.chainId, symbol: coin.symbol },
    restart: () => setHistory(["select"]),
    toWallet: () => toWallet(),
    crumb,
    change: () => openPicker("change"),
  }
  const open = sheet(nav)
  // A deposit that cannot start now says why in place of the first step.
  const blocked = !!status && !open
  const step = blocked ? "select" : history.at(-1) ?? "select"

  // Steps slide sideways by direction; the picker rises from below, and what a pick in it leads to
  // fades in.
  const key = picking ? "picker" : open?.key ?? step
  const depth = history.length + (open ? 1 : 0) + (picking ? 1 : 0)
  const [seen, setSeen] = useState({ key, depth, dir: "" })
  if (seen.key !== key) {
    const dir =
      key === "picker"
        ? styles.up!
        : seen.key === "picker"
        ? styles.settle!
        : depth < seen.depth
        ? styles.back!
        : styles.fwd!
    setSeen({ key, depth, dir })
  }

  /** Every step goes back; the first one closes the flow. */
  const back = () => {
    if (picking) return setPicking(null)
    if (history.length > 1) return setHistory((h) => h.slice(0, -1))
    onClose()
  }
  /** A coin from the picker: the first step moves on to the method, a change returns to its step. */
  const choose = (chain: number, symbol: string) => {
    const mode = picking
    setPicking(null)
    if (mode === "change") return change(chain, symbol)
    pick(chain, symbol)
    go("method")
  }

  const chrome = (
    <>
      <div className="ww-deposit-warning__back">
        <TopNavIconButton icon="chevron-left" ariaLabel={copy.back} onClick={back} />
      </div>
      <div className="ww-deposit-warning__close">
        <TopNavIconButton icon="x" ariaLabel={copy.close} onClick={onClose} />
      </div>
    </>
  )
  const card = (label: string, children: ReactNode, crumbed = false) => (
    <Modal
      variant="bare"
      label={label}
      className={`ww-deposit-warning ww-deposit-sheet ${styles.step}`}
      onClose={onClose}
    >
      {chrome}
      {crumbed && crumb(false)}
      {children}
    </Modal>
  )
  const head = (title: string, subtitle?: string) => (
    <div className="ww-deposit-sheet__head">
      <GradientText size={24} weight={700}>
        {title}
      </GradientText>
      {subtitle && <p>{subtitle}</p>}
    </div>
  )
  const row = (
    props: {
      icon: ReactNode
      title: string
      detail?: string
      comingSoon?: boolean
      onClick: () => void
    },
    disabled = false,
  ) => (
    <button
      type="button"
      className={`zkm-btn-reset zkm-pressable ww-move-landing__new ${styles.row}`}
      disabled={disabled}
      onClick={props.onClick}
    >
      <span className="ww-move-landing__plus">{props.icon}</span>
      <span>
        <b>{props.title}</b>
        {props.detail && <small>{props.detail}</small>}
      </span>
      {props.comingSoon ? <ComingSoonPill /> : !disabled && <RowChevron />}
    </button>
  )

  const picker = () => {
    const shownChain = pickChain ?? network.chainId
    const shownNetwork = networks.find((n) => n.chainId === shownChain) ?? network
    const chips = networks.slice(0, POPULAR_NETWORKS)
    if (!chips.some((n) => n.chainId === shownChain)) chips.push(shownNetwork)
    const title = labels?.from ?? copy.picker.title
    return card(
      title,
      <>
        {head(title)}
        <div className={styles.chips} role="group" aria-label={copy.picker.network}>
          {chips.map((n) => (
            <button
              key={n.chainId}
              type="button"
              className={`zkm-btn-reset ${styles.chip}`}
              data-testid={`deposit-chain-${n.chainId}`}
              aria-pressed={!allNetworks && n.chainId === shownChain}
              onClick={() => {
                setSwapped(true)
                setPickChain(n.chainId)
                setAllNetworks(false)
              }}
            >
              <ChainIcon chainId={n.chainId} name={n.name} size={24} />
              {n.name}
            </button>
          ))}
          {networks.length > chips.length && (
            <button
              type="button"
              className={`zkm-btn-reset ${styles.chip} ${styles.more}`}
              data-testid="deposit-all-networks"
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
          key={allNetworks ? "networks" : shownChain}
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
              onPick={(id) => {
                setSwapped(true)
                setPickChain(Number(id))
                setAllNetworks(false)
              }}
            />
          ) : (
            <PickerList
              key="coins"
              searchLabel={copy.picker.searchCoins}
              section={fmt(copy.picker.coinsOn, { network: shownNetwork.name })}
              selected={shownChain === network.chainId ? coin.symbol : undefined}
              items={coinsOn(shownChain).map((c) => ({
                id: c.symbol,
                icon: c.icon,
                title: c.name,
                tag: c.symbol,
                detail: shownNetwork.detail,
                comingSoon: c.comingSoon,
              }))}
              onPick={(symbol) => choose(shownChain, symbol)}
            />
          )}
        </div>
      </>,
    )
  }

  const own = () => {
    if (step === "privacy")
      return (
        <DepositPrivacyDisclaimer
          crumb={crumb(false)}
          rows={privacyRows}
          onContinue={onAddress}
          onBack={back}
          onClose={onClose}
        />
      )
    if (step === "method")
      return card(
        copy.method.title,
        <>
          {head(
            copy.method.title,
            fmt(copy.method.subtitle, { coin: coin.symbol, network: network.name }),
          )}
          <div className={styles.rows}>
            {row(
              {
                icon: <Icon name="qr-code" size={22} color="#fff" />,
                title: labels?.address ?? copy.method.address,
                detail: onL1 ? copy.method.addressDetail : copy.method.addressL1Only,
                comingSoon: !onL1,
                onClick: () => (privacyRows ? go("privacy") : onAddress()),
              },
              !onL1 || !addressReady,
            )}
            {row(
              {
                icon: <Icon name="wallet" size={22} color="#fff" />,
                title: copy.method.wallet,
                detail:
                  (onL1 ? !fundReady : !bridgeReady) && labels?.walletBlocked
                    ? labels.walletBlocked
                    : copy.method.walletDetail,
                onClick: () => toWallet(),
              },
              onL1 ? !fundReady : !bridgeReady,
            )}
          </div>
        </>,
        true,
      )
    return card(
      copy.select.title,
      <>
        {heading ?? head(copy.select.title, copy.select.subtitle)}
        {status ?? (
          <>
            <div className="ww-deposit-coin__fields">
              <div className="ww-deposit-coin__field">
                <span>{labels?.from ?? copy.select.from}</span>
                <button
                  type="button"
                  className="zkm-btn-reset ww-deposit-coin__select"
                  data-testid="deposit-coin-select"
                  aria-haspopup="dialog"
                  onClick={() => openPicker("start")}
                >
                  {coinsOn(network.chainId, 44).find((c) => c.symbol === coin.symbol)?.icon}
                  <span className="ww-deposit__coin-name">
                    {fmt(copy.crumb.label, { coin: coin.symbol, network: network.name })}
                    <small>{network.detail}</small>
                  </span>
                  <Icon name="chevron-down" size={12} color="#fdfdfd" />
                </button>
              </div>
              <p className="ww-deposit-coin__note">
                {onL1
                  ? l1Note ??
                    fmt(copy.select.noteL1, { coin: coin.symbol, settlement: settlementSymbol })
                  : fmt(copy.select.noteBridge, { coin: coin.symbol, network: network.name })}
              </p>
            </div>
            <PrimaryGradientButton
              title={copy.select.continue}
              testId="deposit-select-continue"
              onClick={() => go("method")}
              className="ww-deposit-sheet__cta"
            />
          </>
        )}
      </>,
    )
  }

  return (
    <ModalSteps label={copy.label} className={[styles.card, seen.dir].join(" ")}>
      <Fragment key={key}>{picking ? picker() : open ? open.node : own()}</Fragment>
    </ModalSteps>
  )
}

/** The picked network and coin over a step. Unlocked it opens the picker; locked it only names them. */
function Crumb({
  network,
  coin,
  coinIcon,
  locked,
  onOpen,
}: {
  network: { chainId: number; name: string }
  coin: string
  coinIcon: ReactNode
  locked: boolean
  onOpen: () => void
}) {
  if (locked)
    return (
      <div className={styles.crumbBar}>
        <p className={styles.crumbLocked}>
          {fmt(copy.crumb.locked, { network: network.name, coin })}
        </p>
      </div>
    )
  return (
    <div className={styles.crumbBar}>
      <button
        type="button"
        className={`zkm-btn-reset ${styles.crumb}`}
        data-testid="deposit-crumb"
        aria-haspopup="dialog"
        aria-label={copy.crumb.change}
        onClick={onOpen}
      >
        <span className={styles.crumbCoin}>
          {coinIcon}
          <span className={styles.crumbChain}>
            <ChainIcon chainId={network.chainId} name={network.name} size={10} />
          </span>
        </span>
        <span className={styles.crumbText}>
          {fmt(copy.crumb.label, { coin, network: network.name })}
        </span>
        <Icon name="chevron-down" size={12} color="var(--text-secondary)" />
      </button>
    </div>
  )
}

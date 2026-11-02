import { Fragment, useRef, useState, type ReactNode } from "react"
import type { Hex } from "viem"
import {
  ContactRow,
  GradientText,
  Icon,
  PrimaryGradientButton,
  RowChevron,
  TopNavIconButton,
} from "@obsidion/web-ds"
import { fmt } from "../../../lib/fmt"
import { ChainIcon } from "../../../ui/ChainIcon"
import { Modal, ModalSteps } from "../../../ui/Modal"
import { shortL1Addr } from "../../../ui/format"
import { usePickerDismiss } from "../../../ui/usePickerDismiss"
import type { SavedL1Wallet } from "../../withdraw/WithdrawScreen"
import { tokenName } from "../../withdraw/withdrawAssets"
import type { BridgeRoute } from "../bridgeChains"
import { CoinIcon } from "../DepositAddressSheet"
import { DepositPrivacyDisclaimer } from "../DepositPrivacyDisclaimer"
import { mockDeposit } from "../../../dev/mockDeposit"
import type { DepositTokenOption } from "../loadDepositFacts"
import copy from "./DepositFlow.copy"
import styles from "./DepositFlow.module.css"

type Step = "select" | "method" | "privacy" | "connect"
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
  /** Opens the crumb's network and coin menu. */
  change: () => void
}

/** A sheet the screen owns, shown as the flow's current step. */
export interface DepositFlowSheet {
  key: string
  node: ReactNode
  /** Follows a new network or coin, or closes the sheet for the flow to pick the next step. */
  onOrigin?: (next: DepositOrigin) => "kept" | "closed"
}

interface Coin {
  symbol: string
  name: string
  icon: ReactNode
  comingSoon?: boolean
}

/**
 * One modal for every deposit: network and coin, then how to send, then the address or the
 * wallet. The address, funding and bridge sheets belong to the screen; it hands back the one that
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
  savedWallets,
  account,
  walletName,
  desktop,
  fundReady,
  addressReady,
  status,
  privacyRows,
  onAddress,
  onWallet,
  onConnectAnother,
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
  savedWallets: SavedL1Wallet[]
  account: Hex | null
  walletName: string | null
  /** The transfer is approved in the browser: there is no wallet to pick on the L1. */
  desktop: boolean
  /** The L1 fee is known, so a wallet can fund. */
  fundReady: boolean
  /** An address can be handed out now. */
  addressReady: boolean
  /** Why no deposit can start; replaces the first step's fields. */
  status?: ReactNode
  /** The privacy step's minimum, fee and limit rows. */
  privacyRows: ReactNode
  onAddress: () => void
  /** Sends from the connected wallet, connecting one first when there is none. */
  onWallet: (kind: WalletKind, saved?: SavedL1Wallet) => void
  /** Connects a wallet in place of the connected one, then sends from it as `onWallet` would. */
  onConnectAnother: (kind: WalletKind) => void
  sheet: (nav: DepositFlowNav) => DepositFlowSheet | undefined
  onClose: () => void
}) {
  // Dev `/deposit?mock=` starts at the mocked step.
  const mock = import.meta.env.DEV ? mockDeposit() : undefined
  const seeded = mock?.seed?.entry && mock
  const [history, setHistory] = useState<Step[]>(seeded?.seed?.flow ?? ["select"])
  const [chainId, setChainId] = useState(seeded?.origin.chainId ?? l1ChainId)
  const [symbol, setSymbol] = useState(seeded?.origin.symbol ?? token.symbol)
  const [menu, setMenu] = useState(seeded?.seed?.menu ?? false)

  const networks = [
    { chainId: l1ChainId, name: chainName, detail: copy.networkDetail.l1 },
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
          const coin = coins.find((c) => c.symbol === t.symbol)
          return {
            symbol: t.symbol,
            name: tokenName(t.symbol),
            icon: coin ? (
              <CoinIcon token={coin} size={size} badge={false} />
            ) : (
              <ChainIcon chainId={0} name={t.symbol} size={size} />
            ),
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
  const back = () => setHistory((h) => (h.length > 1 ? h.slice(0, -1) : h))
  const kind: WalletKind = onL1 ? "fund" : "bridge"
  const others = savedWallets.filter(
    (w) => !account || w.address.toLowerCase() !== account.toLowerCase(),
  )
  /** `l1` is the network about to be picked, where it is not yet the shown one. */
  const toWallet = (l1 = onL1) => {
    const as: WalletKind = l1 ? "fund" : "bridge"
    if (saved || (l1 && desktop)) return onWallet(as, saved)
    if (!account && others.length === 0) return onWallet(as)
    go("connect")
  }

  /** A pick from the crumb: the open step follows it, or the flow re-plans from the method. */
  const change = (nextChain: number, nextSymbol: string) => {
    setMenu(false)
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
  const small = coinsOn(network.chainId, 20)
  const crumb = (locked: boolean) => (
    <Crumb
      network={network}
      coin={coin.symbol}
      coinIcon={small.find((c) => c.symbol === coin.symbol)?.icon}
      networks={networks}
      coins={small}
      l1ChainId={l1ChainId}
      locked={locked}
      open={menu}
      setOpen={setMenu}
      onPick={change}
    />
  )

  const nav: DepositFlowNav = {
    origin: { chainId: network.chainId, symbol: coin.symbol },
    restart: () => setHistory(["select"]),
    toWallet: () => toWallet(),
    crumb,
    change: () => setMenu(true),
  }
  const open = sheet(nav)
  // A deposit that cannot start now says why in place of the first step.
  const blocked = !!status && !open
  const step = blocked ? "select" : history.at(-1) ?? "select"

  // Forward slides in from the right, back from the left.
  const key = open?.key ?? step
  const depth = history.length + (open ? 1 : 0)
  const [seen, setSeen] = useState({ key, depth, dir: "" })
  if (seen.key !== key) {
    setSeen({ key, depth, dir: depth < seen.depth ? styles.back! : styles.fwd! })
    setMenu(false)
  }

  const chrome = (
    <>
      {step !== "select" && (
        <div className="ww-deposit-warning__back">
          <TopNavIconButton icon="chevron-left" ariaLabel={copy.back} onClick={back} />
        </div>
      )}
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
    props: { icon: ReactNode; title: string; detail?: string; onClick: () => void },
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
      {!disabled && <RowChevron />}
    </button>
  )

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
                title: copy.method.address,
                detail: onL1 ? copy.method.addressDetail : copy.method.addressL1Only,
                onClick: () => go("privacy"),
              },
              !onL1 || !addressReady,
            )}
            {row(
              {
                icon: <Icon name="wallet" size={22} color="#fff" />,
                title: copy.method.wallet,
                detail: copy.method.walletDetail,
                onClick: () => toWallet(),
              },
              onL1 && !fundReady,
            )}
          </div>
        </>,
        true,
      )
    if (step === "connect") {
      return card(
        copy.connect.title,
        <>
          {head(
            copy.connect.title,
            fmt(copy.connect.subtitle, { coin: coin.symbol, network: network.name }),
          )}
          {account && (
            <section className={styles.group}>
              <span className={styles.groupHead}>{copy.connect.connected}</span>
              <div className="ww-move-landing__list">
                <ContactRow
                  name={walletName ?? copy.connect.walletFallback}
                  tag={shortL1Addr(account)}
                  isL1
                  onClick={() => onWallet(kind)}
                />
              </div>
            </section>
          )}
          {others.length > 0 && (
            <section className={styles.group}>
              <span className={styles.groupHead}>{copy.connect.saved}</span>
              <div className="ww-move-landing__list">
                {others.map((w) => (
                  <ContactRow
                    key={w.address}
                    name={w.name}
                    tag={shortL1Addr(w.address)}
                    isL1
                    onClick={() => onWallet(kind, w)}
                  />
                ))}
              </div>
            </section>
          )}
          <div className={styles.rows}>
            {row({
              icon: <Icon name="plus" size={24} color="#fff" />,
              title: copy.connect.another,
              onClick: () => onConnectAnother(kind),
            })}
          </div>
        </>,
        true,
      )
    }
    return card(
      copy.select.title,
      <>
        {head(copy.select.title, copy.select.subtitle)}
        {status ?? (
          <>
            <div className="ww-deposit-coin__fields">
              <SelectField
                label={copy.select.network}
                testId="deposit-network-select"
                icon={<ChainIcon chainId={network.chainId} name={network.name} size={44} />}
                title={network.name}
                detail={network.detail}
                selected={String(network.chainId)}
                options={networks.map((n) => ({
                  id: String(n.chainId),
                  icon: <ChainIcon chainId={n.chainId} name={n.name} size={32} />,
                  title: n.name,
                  detail: n.detail,
                }))}
                onPick={(id) => pick(Number(id), coin.symbol)}
              />
              <SelectField
                label={copy.select.coin}
                testId="deposit-coin-select"
                icon={coinsOn(network.chainId, 44).find((c) => c.symbol === coin.symbol)?.icon}
                title={coin.symbol}
                detail={fmt(copy.select.coinDetail, { name: coin.name, network: network.name })}
                selected={coin.symbol}
                options={offered.map((c) => ({
                  id: c.symbol,
                  icon: c.icon,
                  title: c.symbol,
                  detail: fmt(copy.select.coinDetail, { name: c.name, network: network.name }),
                  disabled: c.comingSoon,
                }))}
                onPick={(id) => pick(network.chainId, id)}
              />
              <p className="ww-deposit-coin__note">
                {onL1
                  ? fmt(copy.select.noteL1, { coin: coin.symbol, settlement: settlementSymbol })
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
      <Fragment key={key}>{open ? open.node : own()}</Fragment>
    </ModalSteps>
  )
}

/**
 * The picked network and coin over a step. Unlocked it opens a menu that changes either in place;
 * locked it only names them.
 */
function Crumb({
  network,
  coin,
  coinIcon,
  networks,
  coins,
  l1ChainId,
  locked,
  open,
  setOpen,
  onPick,
}: {
  network: { chainId: number; name: string }
  coin: string
  coinIcon: ReactNode
  networks: { chainId: number; name: string }[]
  /** The coins `network` offers. */
  coins: Coin[]
  l1ChainId: number
  locked: boolean
  open: boolean
  setOpen: (open: boolean) => void
  onPick: (chainId: number, symbol: string) => void
}) {
  const anchor = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  usePickerDismiss(open && !locked, setOpen, anchor, trigger)
  if (locked)
    return (
      <div className={styles.crumbBar}>
        <p className={styles.crumbLocked}>
          {fmt(copy.crumb.locked, { network: network.name, coin })}
        </p>
      </div>
    )
  return (
    <div className={styles.crumbBar} ref={anchor}>
      <button
        ref={trigger}
        type="button"
        className={`zkm-btn-reset ${styles.crumb}`}
        data-testid="deposit-crumb"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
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
      {open && (
        <div role="dialog" aria-label={copy.crumb.menu} className={styles.menu}>
          <p className={styles.menuHead}>{copy.crumb.coin}</p>
          <div className={styles.menuCoins}>
            {coins.map((c) => (
              <button
                key={c.symbol}
                type="button"
                className={`zkm-btn-reset ${styles.menuCoin}`}
                aria-pressed={c.symbol === coin}
                disabled={c.comingSoon}
                onClick={() => onPick(network.chainId, c.symbol)}
              >
                {c.icon}
                {c.symbol}
              </button>
            ))}
          </div>
          <p className={styles.menuHead}>{copy.crumb.network}</p>
          <div className={styles.menuNets}>
            {networks.map((n) => (
              <button
                key={n.chainId}
                type="button"
                className={`zkm-btn-reset ${styles.menuNet}`}
                aria-pressed={n.chainId === network.chainId}
                onClick={() => onPick(n.chainId, coin)}
              >
                <ChainIcon chainId={n.chainId} name={n.name} size={24} />
                <b>{n.name}</b>
                <small>{n.chainId === l1ChainId ? copy.crumb.address : copy.crumb.bridge}</small>
                {n.chainId === network.chainId && (
                  <span className="ww-picker-list__check">
                    <Icon name="check" size={10} color="#212121" />
                  </span>
                )}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

/** A first-step field that opens its options as a list under it. */
function SelectField({
  label,
  testId,
  icon,
  title,
  detail,
  selected,
  options,
  onPick,
}: {
  label: string
  testId: string
  icon: ReactNode
  title: string
  detail: string
  selected: string
  options: { id: string; icon: ReactNode; title: string; detail: string; disabled?: boolean }[]
  onPick: (id: string) => void
}) {
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  usePickerDismiss(open, setOpen, anchor, trigger)
  return (
    <div className="ww-deposit-coin__field" ref={anchor}>
      <span>{label}</span>
      <button
        ref={trigger}
        type="button"
        className="zkm-btn-reset ww-deposit-coin__select"
        data-testid={testId}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {icon}
        <span className="ww-deposit__coin-name">
          {title}
          <small>{detail}</small>
        </span>
        <Icon name="chevron-down" size={16} />
      </button>
      {open && (
        <div className="ww-deposit__picker ww-deposit-coin__list" role="listbox" aria-label={label}>
          {options.map((o) => (
            <button
              key={o.id}
              type="button"
              role="option"
              className="zkm-btn-reset ww-deposit__picker-row"
              data-testid={`picker-${o.id}`}
              aria-selected={o.id === selected}
              disabled={o.disabled}
              onClick={() => {
                setOpen(false)
                if (o.id !== selected) onPick(o.id)
              }}
            >
              {o.icon}
              <span>
                <b>{o.title}</b>
                <small>{o.detail}</small>
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

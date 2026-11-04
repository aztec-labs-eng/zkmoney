import { Fragment, useState, type ReactNode } from "react"
import { ComingSoonPill, Icon, PrimaryGradientButton, RowChevron } from "@obsidion/web-ds"
import { fmt } from "../../../lib/fmt"
import { Crumb } from "../../../ui/flow/Crumb"
import { FlowCard, FlowHead } from "../../../ui/flow/FlowCard"
import flowCopy from "../../../ui/flow/flow.copy"
import styles from "../../../ui/flow/flow.module.css"
import { NetworkCoinPicker } from "../../../ui/flow/NetworkCoinPicker"
import type { Coin } from "../../../ui/flow/NetworkCoinPicker"
import { settleStep, useFlowSteps } from "../../../ui/flow/useFlowSteps"
import { ModalSteps } from "../../../ui/Modal"
import type { SavedL1Wallet } from "../../withdraw/savedL1Wallets"
import { tokenName } from "../../withdraw/withdrawAssets"
import type { BridgeRoute } from "../bridgeChains"
import { CoinIcon, OriginTokenIcon } from "../DepositAddressSheet"
import { DepositPrivacyDisclaimer } from "../DepositPrivacyDisclaimer"
import { mockDeposit } from "../../../dev/mockDeposit"
import walletCopy from "../ChangeWalletPicker/ChangeWalletPicker.copy"
import type { DepositTokenOption } from "../../sipa/loadDepositFacts"
import copy from "./DepositFlow.copy"

type Step = "select" | "method" | "privacy"
export type DepositFlowStep = Step

export type WalletKind = "fund" | "bridge"

/**
 * "start" picks for the first step and moves on; "change" changes the open step in place; "wallet"
 * changes the account the open sheet sends from.
 */
type PickerMode = "start" | "change" | "wallet"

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
  /** Opens the wallet picker over the open sheet; set with `walletPicker`. */
  changeWallet?: () => void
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
  walletPicker,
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
  /** The wallet picker's rows; `close` returns to the sheet under it. */
  walletPicker?: (close: () => void) => ReactNode
  onClose: () => void
}) {
  // Dev `/deposit?mock=` starts at the mocked step.
  const mock = import.meta.env.DEV ? mockDeposit() : undefined
  const seeded = mock?.seed?.entry && mock
  const [history, setHistory] = useState<Step[]>(seeded?.seed?.flow ?? ["select"])
  const [chainId, setChainId] = useState(seeded?.origin.chainId ?? startChainId ?? l1ChainId)
  const [symbol, setSymbol] = useState(seeded?.origin.symbol ?? startSymbol ?? token.symbol)
  const [picking, setPicking] = useState<PickerMode | null>(seeded?.seed?.picker ? "start" : null)
  // The last mode opened, still shown while the closed picker slides out.
  const [mode, setMode] = useState<PickerMode>("start")
  // Each opening remounts the picker, which starts it again from the current pick.
  const [opened, setOpened] = useState(0)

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
  const openPicker = (next: PickerMode) => {
    setOpened((n) => n + 1)
    setMode(next)
    setPicking(next)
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
    changeWallet: walletPicker && (() => openPicker("wallet")),
  }
  const open = sheet(nav)
  // A deposit that cannot start now says why in place of the first step.
  const blocked = !!status && !open
  const step = blocked ? "select" : history.at(-1) ?? "select"

  const { showPicker, key, dir } = useFlowSteps({
    key: open?.key ?? step,
    depth: history.length + (open ? 1 : 0),
    picking: !!picking,
  })

  /** Every step goes back; the first one closes the flow. */
  const back = () => {
    if (showPicker) return setPicking(null)
    if (history.length > 1) return setHistory((h) => h.slice(0, -1))
    onClose()
  }
  /** A coin from the picker: the first step moves on to the method, a change returns to its step. */
  const choose = (chain: number, symbol: string) => {
    const was = picking
    if (!was || was === "wallet") return
    setPicking(null)
    if (was === "change") return change(chain, symbol)
    pick(chain, symbol)
    go("method")
  }

  const card = (label: string, children: ReactNode, crumbed = false) => (
    <FlowCard label={label} onBack={back} onClose={onClose} crumb={crumbed && crumb(false)}>
      {children}
    </FlowCard>
  )
  const head = (title: string, subtitle?: string) => <FlowHead title={title} subtitle={subtitle} />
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
    if (mode === "wallet" && walletPicker) {
      const close = () => setPicking(null)
      return (
        <FlowCard label={walletCopy.title} onBack={close} onClose={onClose}>
          {head(walletCopy.title)}
          <Fragment key={opened}>{walletPicker(close)}</Fragment>
        </FlowCard>
      )
    }
    const title = labels?.from ?? copy.picker.title
    // A later step keeps its coin where the chain offers it; the first step picks a coin.
    return card(
      title,
      <>
        {head(title)}
        <NetworkCoinPicker
          key={opened}
          networks={networks}
          coinsOn={coinsOn}
          current={{ chainId: network.chainId, symbol: coin.symbol }}
          keepsCoin={mode === "change"}
          onPick={choose}
        />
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
                    {fmt(flowCopy.crumb.label, { coin: coin.symbol, network: network.name })}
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
    <ModalSteps
      label={copy.label}
      animateHeight
      className={[styles.card, dir].join(" ")}
      onAnimationEnd={settleStep}
    >
      <Fragment key={key}>{showPicker ? picker() : open ? open.node : own()}</Fragment>
    </ModalSteps>
  )
}

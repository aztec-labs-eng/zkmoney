import { Fragment, useState, type ReactNode } from "react"
import { useStore } from "@obsidion/front-core/react"
import type { Address } from "viem"
import { Icon, InfoBox, PrimaryGradientButton, RowChevron, TextLink } from "@obsidion/web-ds"
import { fmt } from "../../../lib/fmt"
import { Crumb } from "../../parts/flow/Crumb/Crumb"
import { FlowCard, FlowHead } from "../../parts/flow/FlowCard/FlowCard"
import flowCopy from "../../parts/flow/flow.copy"
import flowStyles from "../../parts/flow/flow.module.css"
import { NetworkCoinPicker } from "../../parts/flow/NetworkCoinPicker/NetworkCoinPicker"
import { WalletPill } from "../../parts/flow/WalletPill/WalletPill"
import type { Coin, PickerNetwork } from "../../parts/flow/NetworkCoinPicker/NetworkCoinPicker"
import { settleStep, useFlowSteps } from "../../parts/flow/useFlowSteps"
import { ModalSteps } from "../../parts/Modal"
import {
  lastDepositNetwork,
  rememberDepositNetwork,
} from "../../../platform/storage/lastDepositNetwork"
import { useSession } from "../../../session/session"
import { tokenName } from "@obsidion/wallet-features/token/tokenName"
import { tokenLabel } from "@obsidion/wallet-features/format"
import {
  firstDepositNetwork,
  tokenAddress,
} from "@obsidion/wallet-features/flows/deposit/bridgeChains"
import type { BridgeRoute } from "@obsidion/wallet-features/flows/deposit/bridgeChains"
import type { AcrossChain } from "@obsidion/config-client"
import { CoinIcon, OriginTokenIcon } from "../../parts/CoinIcon/CoinIcon"
import { CoinBalance } from "../CoinBalance/CoinBalance"
import { coinPricing } from "@obsidion/wallet-features/deposit/coinBalance"
import { DepositPrivacyDisclaimer } from "../DepositPrivacyDisclaimer/DepositPrivacyDisclaimer"
import walletCopy from "@obsidion/wallet-features/deposit/ChangeWalletPicker/ChangeWalletPicker.copy"
import copy from "@obsidion/wallet-features/deposit/DepositFlow/DepositFlow.copy"
import styles from "./DepositFlow.module.css"
import {
  addMoneyNetworkMinutes,
  orderAddMoneyTokens,
} from "@obsidion/wallet-features/flows/deposit/addMoney"
import { useDepositArrivalMinutes } from "@obsidion/wallet-features/flows/deposit/useDepositArrivalMinutes"
import type { DepositTokenOption } from "@obsidion/front-core"
import type { SavedL1Wallet } from "@obsidion/front-core"
import type {
  DepositFlowStep,
  DepositIntent,
  WalletKind,
} from "@obsidion/wallet-features/deposit/depositStart"

type PickerMode = "start" | "change" | "wallet"

export interface DepositOrigin {
  chainId: number
  symbol: string
}

export interface DepositFlowNav {
  origin: DepositOrigin
  restart: () => void
  toWallet: () => void
  crumb: (locked: boolean) => ReactNode
  change: () => void
  changeWallet?: () => void
}

export interface DepositFlowSheet {
  key: string
  node: ReactNode
  onOrigin?: (next: DepositOrigin) => "kept" | "closed"
}

export interface DepositFlowLabels {
  from?: string
  address?: string
  walletBlocked?: string
}

export function DepositFlow({
  l1ChainId,
  chainName,
  coins,
  investCoins = [],
  onInvestCoin,
  onCoinPicked,
  token,
  onPickToken,
  routes,
  saved,
  wallet,
  walletChainId,
  account,
  intent,
  startChainId,
  startSymbol,
  originLocked = false,
  steps,
  intro,
  labels,
  fundReady,
  bridgeReady = true,
  addressReady,
  status,
  privacyRows,
  onAddress,
  onWallet,
  sheet,
  walletPicker,
  onConnect,
  onClose,
}: {
  l1ChainId: number
  chainName: string
  coins: DepositTokenOption[]
  investCoins?: DepositTokenOption[]
  onInvestCoin?: (coin: DepositTokenOption) => void
  onCoinPicked?: (chainId: number, symbol: string) => void
  token: DepositTokenOption
  onPickToken: (token: DepositTokenOption) => void
  routes: BridgeRoute<AcrossChain>[]
  saved?: SavedL1Wallet
  wallet?: { name: string; address: string }
  walletChainId?: number
  account?: Address
  intent?: DepositIntent
  startChainId?: number
  startSymbol?: string
  originLocked?: boolean
  steps?: DepositFlowStep[]
  intro?: { heading: ReactNode; l1Note: ReactNode }
  labels?: DepositFlowLabels
  fundReady: boolean
  bridgeReady?: boolean
  addressReady: boolean
  status?: ReactNode
  privacyRows?: ReactNode
  onAddress: () => void
  onWallet: (kind: WalletKind, saved?: SavedL1Wallet) => void
  sheet: (nav: DepositFlowNav) => DepositFlowSheet | undefined
  walletPicker?: (close: () => void) => ReactNode
  onConnect?: () => void
  onClose: () => void
}) {
  const session = useSession()
  const { device, database } = session
  const l1Minutes = useDepositArrivalMinutes(session)
  const first: DepositFlowStep = intro ? "intro" : "pick"
  const [history, setHistory] = useState<DepositFlowStep[]>(steps ?? [first])
  const [chainId, setChainId] = useState(startChainId ?? l1ChainId)
  const [symbol, setSymbol] = useState(startSymbol ?? token.symbol)
  const [picked, setPicked] = useState(!!startSymbol)
  const [picking, setPicking] = useState<PickerMode | null>(null)
  const [mode, setMode] = useState<PickerMode>("start")
  const [opened, setOpened] = useState(0)
  const lastNetwork = lastDepositNetwork(useStore(device).lastDepositNetwork)

  const timed = (
    chainId: number,
    name: string,
    bridged?: { etaMinutes: number },
  ): PickerNetwork => {
    const minutes = addMoneyNetworkMinutes(bridged, l1Minutes)
    return {
      chainId,
      name,
      ...(minutes === undefined ? {} : { eta: fmt(copy.networkEta, { minutes }) }),
    }
  }
  const networks: PickerNetwork[] = [
    timed(l1ChainId, chainName),
    ...routes.map(({ chain }) => timed(chain.chainId, chain.name, chain)),
  ]
  const balance = (id: number, address: Address, coinSymbol: string, label = coinSymbol) =>
    account && (
      <CoinBalance
        account={account}
        chainId={id}
        l1={id === l1ChainId}
        token={address}
        symbol={coinSymbol}
        label={label}
        pricing={coinPricing(coins, coinSymbol)}
      />
    )
  const coinsOn = (id: number, size = 40): Coin[] =>
    id === l1ChainId
      ? orderAddMoneyTokens([...coins, ...investCoins]).map((coin) => ({
          symbol: coin.symbol,
          name: tokenName(coin.symbol),
          icon: <CoinIcon token={coin} size={size} />,
          trailing: balance(id, coin.address, coin.symbol),
        }))
      : (routes.find((r) => r.chain.chainId === id)?.tokens ?? []).map((t) => {
          return {
            symbol: t.symbol,
            label: tokenLabel(t),
            name: tokenName(t.symbol),
            icon: <OriginTokenIcon symbol={t.symbol} coins={coins} size={size} />,
            comingSoon: t.comingSoon,
            trailing: t.comingSoon
              ? undefined
              : balance(id, tokenAddress(t), t.symbol, tokenLabel(t)),
          }
        })
  const network = networks.find((n) => n.chainId === chainId) ?? networks[0]!
  const offered = coinsOn(network.chainId)
  const coin = offered.find((c) => c.symbol === symbol && !c.comingSoon) ?? offered[0]!
  const onL1 = network.chainId === l1ChainId
  const walletOff = onL1 ? !fundReady : !bridgeReady
  const firstNetwork = firstDepositNetwork({
    intent,
    networks,
    l1ChainId,
    lastNetwork,
    walletChainId,
  })

  const pick = (nextChain: number, nextSymbol: string): DepositOrigin | undefined => {
    const list = coinsOn(nextChain).filter((c) => !c.comingSoon)
    const kept = list.find((c) => c.symbol === nextSymbol) ?? list[0]
    setChainId(nextChain)
    if (!intro) {
      rememberDepositNetwork(database, nextChain)
    }
    if (!kept) return undefined
    setSymbol(kept.symbol)
    setPicked(true)
    const l1Coin = nextChain === l1ChainId && coins.find((c) => c.symbol === kept.symbol)
    if (l1Coin) onPickToken(l1Coin)
    return { chainId: nextChain, symbol: kept.symbol }
  }
  const go = (next: DepositFlowStep) => setHistory((h) => [...h, next])
  const walletReady = (l1: boolean) => (l1 ? fundReady : bridgeReady)
  const toWallet = (l1 = onL1) => {
    if (walletReady(l1)) onWallet(l1 ? "fund" : "bridge", saved)
  }
  const proceed = (nextChain: number) => {
    const l1 = nextChain === l1ChainId
    if (intent === "wallet" && walletReady(l1)) return toWallet(l1)
    if (intent === "address" && l1 && addressReady && privacyRows) return go("privacy")
    go("method")
  }
  const toL1 = () => {
    if (!pick(l1ChainId, coin.symbol)) return
    if (intent === "address" && addressReady && privacyRows) go("privacy")
  }

  const change = (nextChain: number, nextSymbol: string) => {
    if (nextChain === network.chainId && nextSymbol === coin.symbol) return
    const next = pick(nextChain, nextSymbol)
    if (!next) return
    const kept = open
      ? open.onOrigin?.(next) === "kept"
      : step !== "privacy" || next.chainId === l1ChainId
    if (kept) return
    setHistory([first, "method"])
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
      coin={coin.label ?? coin.symbol}
      coinIcon={coinsOn(network.chainId, 20).find((c) => c.symbol === coin.symbol)?.icon}
      locked={locked || originLocked}
      onOpen={() => openPicker("change")}
    />
  )

  const nav: DepositFlowNav = {
    origin: { chainId: network.chainId, symbol: coin.symbol },
    restart: () => setHistory([first]),
    toWallet: () => toWallet(),
    crumb,
    change: () => openPicker("change"),
    changeWallet: walletPicker && (() => openPicker("wallet")),
  }
  const open = sheet(nav)
  const blocked = !!status && !open
  const step = blocked ? first : history.at(-1) ?? first

  const { showPicker, key, dir } = useFlowSteps({
    key: open?.key ?? step,
    depth: history.length + (open ? 1 : 0),
    picking: !!picking,
    opensOnPicker: first === "pick",
  })

  const back = () => {
    if (showPicker) return setPicking(null)
    if (history.length > 1) return setHistory((h) => h.slice(0, -1))
    onClose()
  }
  const choose = (chain: number, symbol: string) => {
    const was = picking
    if (!was || was === "wallet") return
    setPicking(null)
    onCoinPicked?.(chain, symbol)
    const invested = chain === l1ChainId && investCoins.find((c) => c.symbol === symbol)
    if (invested) return onInvestCoin?.(invested)
    if (was === "change") return change(chain, symbol)
    pick(chain, symbol)
    go("method")
  }

  const card = (label: string, children: ReactNode, crumbed = false, className?: string) => (
    <FlowCard
      label={label}
      onBack={back}
      onClose={onClose}
      crumb={crumbed && crumb(false)}
      className={className}
    >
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
      testId: string
    },
    disabled = false,
  ) => (
    <button
      type="button"
      data-testid={props.testId}
      className={[
        "zkm-btn-reset zkm-pressable ww-move-landing__new ww-move-landing__new--wallet",
        flowStyles.row,
        props.comingSoon && styles.soon,
      ]
        .filter(Boolean)
        .join(" ")}
      disabled={disabled || props.comingSoon}
      onClick={props.onClick}
    >
      <span className="ww-move-landing__plus">{props.icon}</span>
      <span>
        <b className={styles.rowTitle}>
          <span>{props.title}</span>
          {props.comingSoon && <span className={styles.soonPill}>{copy.method.soon}</span>}
        </b>
        {props.detail && <small>{props.detail}</small>}
      </span>
      {!props.comingSoon && !disabled && <RowChevron />}
    </button>
  )

  const pickerTitle = labels?.from ?? copy.title
  const walletAside =
    intent === "wallet" && wallet ? (
      <WalletPill wallet={wallet.name} address={wallet.address} />
    ) : (
      !wallet &&
      onConnect && (
        <button
          type="button"
          className={`zkm-btn-reset zkm-pressable zkm-hover ${styles.connect}`}
          data-testid="deposit-connect-wallet"
          onClick={onConnect}
        >
          {copy.connectWallet}
        </button>
      )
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
    return (
      <NetworkCoinPicker
        key={opened}
        title={pickerTitle}
        titleAside={walletAside}
        networks={networks}
        coinsOn={coinsOn}
        current={{ chainId: network.chainId }}
        networkRow
        onPick={choose}
        onBack={back}
        onClose={onClose}
      />
    )
  }

  const own = () => {
    if (step === "privacy")
      return (
        <DepositPrivacyDisclaimer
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
          {head(copy.method.title)}
          <div className={flowStyles.rows}>
            {row(
              {
                icon: <Icon name="wallet" size={20} />,
                title: copy.method.wallet,
                detail: fmt(onL1 ? copy.method.walletSend : copy.method.walletBridge, {
                  network: network.name,
                }),
                onClick: () => toWallet(),
                testId: "deposit-method-wallet",
              },
              walletOff,
            )}
            {walletOff && labels?.walletBlocked && (
              <InfoBox role="status" testId="deposit-method-wallet-off">
                {labels.walletBlocked}
              </InfoBox>
            )}
            {row(
              {
                icon: <Icon name="qr-code" size={20} />,
                title: labels?.address ?? copy.method.address,
                detail: copy.method.addressDetail,
                comingSoon: !onL1,
                onClick: () => (privacyRows ? go("privacy") : onAddress()),
                testId: "deposit-method-address",
              },
              !addressReady,
            )}
            {!onL1 && (
              <InfoBox>
                {fmt(copy.method.l1Only, { network: chainName })}{" "}
                <TextLink onClick={toL1} inline>
                  {chainName}
                </TextLink>{" "}
                {copy.method.l1OnlyAfter}
              </InfoBox>
            )}
          </div>
        </>,
        true,
        flowStyles.method,
      )
    if (step === "pick")
      return blocked ? (
        <FlowCard label={copy.title} onClose={onClose}>
          {head(copy.title)}
          {status}
        </FlowCard>
      ) : (
        <NetworkCoinPicker
          title={pickerTitle}
          titleAside={walletAside}
          networks={networks}
          coinsOn={coinsOn}
          current={{ chainId: picked ? network.chainId : firstNetwork }}
          selected={picked ? coin.symbol : undefined}
          networkRow
          onPick={(chain, symbol) => {
            onCoinPicked?.(chain, symbol)
            const invested = chain === l1ChainId && investCoins.find((c) => c.symbol === symbol)
            if (invested) return onInvestCoin?.(invested)
            if (pick(chain, symbol)) proceed(chain)
          }}
          onBack={history.length > 1 ? back : onClose}
          onClose={onClose}
        />
      )
    return card(
      copy.title,
      <>
        {intro?.heading}
        {status ?? (
          <>
            <div className="ww-deposit-coin__fields">
              <div className="ww-deposit-coin__field">
                <span>{labels?.from ?? copy.intro.from}</span>
                <button
                  type="button"
                  className="zkm-btn-reset ww-deposit-coin__select"
                  data-testid="deposit-coin-select"
                  aria-haspopup="dialog"
                  disabled={originLocked}
                  onClick={() => openPicker("start")}
                >
                  {coinsOn(network.chainId, 44).find((c) => c.symbol === coin.symbol)?.icon}
                  <span className="ww-deposit__coin-name">
                    {fmt(flowCopy.crumb.label, {
                      coin: coin.label ?? coin.symbol,
                      network: network.name,
                    })}
                  </span>
                  {!originLocked && (
                    <Icon name="chevron-down" size={12} color="var(--text-primary)" />
                  )}
                </button>
              </div>
              <p className="ww-deposit-coin__note">
                {onL1
                  ? intro?.l1Note
                  : fmt(copy.intro.noteBridge, {
                      coin: coin.label ?? coin.symbol,
                      network: network.name,
                    })}
              </p>
            </div>
            <PrimaryGradientButton
              title={copy.intro.continue}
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
      className={flowStyles.card}
      dir={dir}
      onAnimationEnd={settleStep}
    >
      <Fragment key={key}>{showPicker ? picker() : open ? open.node : own()}</Fragment>
    </ModalSteps>
  )
}

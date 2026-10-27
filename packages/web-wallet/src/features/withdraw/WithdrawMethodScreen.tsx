import { useEffect, useId, useRef, useState } from "react"
import { Outlet, useMatch, useNavigate } from "react-router-dom"
import { ContactRow, Icon, NumberedStepRow } from "@obsidion/web-ds"
import { getConfig } from "../../config/env"
import { fireEvent } from "../../lib/analytics"
import { ChainIcon, IconStack } from "../../ui/ChainIcon"
import { MethodOption } from "../../ui/MethodOption"
import { shortL1Addr } from "../../ui/format"
import { CoinIcon } from "../deposit/DepositAddressSheet"
import { PrivacyBadge, PrivacyRatedModal } from "./PrivacyBadge"
import { useWalletPrivacy } from "./useWalletPrivacy"
import { useSavedL1Wallets } from "./WithdrawScreen"
import { WITHDRAWAL_RECEIVE_ASSETS } from "./withdrawAssets"
import { BridgeOutModal } from "./BridgeOutModal"
import { bridgeOutChains } from "./bridgeOut"
import { useOxideTuple } from "./useOxideTuple"
import { useL1Wallet } from "../deposit/l1Wallet"
import { useFreshAddressAvailable } from "./freshAddressAvailability"
import { ETHERFI_ASSETS_COPY, useEtherfiAvailable } from "./etherfi"

/** How to add a history-free account in the wallets users most often already hold. */
const WALLET_GUIDES = [
  {
    name: "MetaMask",
    steps: [
      "Open MetaMask and click the account name at the top.",
      "Choose Add account or hardware wallet, then Add a new account.",
      "Copy the new address and paste it on the next step.",
    ],
  },
  {
    name: "Rainbow",
    steps: [
      "Open Rainbow and tap the account name at the top.",
      "Choose Add another wallet, then Create a new wallet.",
      "Copy the new address and paste it on the next step.",
    ],
  },
  {
    name: "Coinbase",
    steps: [
      "Open Coinbase Wallet and tap the account name at the top.",
      "Choose Add & manage wallets, then Create a new wallet.",
      "Copy the new address and paste it on the next step.",
    ],
  },
] as const

function FreshAddressHowTo() {
  const [open, setOpen] = useState(false)
  const [guide, setGuide] = useState<(typeof WALLET_GUIDES)[number]>(WALLET_GUIDES[0])
  const bodyId = useId()
  return (
    <div className="ww-deposit__facts ww-withdraw__howto">
      <button
        type="button"
        className="zkm-btn-reset ww-sheet__fact"
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => setOpen((current) => !current)}
      >
        Need a fresh address? See how to create one.
        <Icon name={open ? "chevron-up" : "chevron-down"} size={16} />
      </button>
      {open && (
        <div id={bodyId} className="ww-deposit__fields">
          <div className="zkm-amount-chips" role="tablist" aria-label="Wallet">
            {WALLET_GUIDES.map((g) => (
              <button
                key={g.name}
                type="button"
                role="tab"
                aria-selected={g === guide}
                className={
                  "zkm-btn-reset zkm-pressable zkm-amount-chip zkm-amount-chip--flat" +
                  (g === guide ? " zkm-amount-chip--selected" : "")
                }
                onClick={() => setGuide(g)}
              >
                {g.name}
              </button>
            ))}
          </div>
          <div className="ww-deposit__fields" role="tabpanel">
            {guide.steps.map((step, i) => (
              <NumberedStepRow key={step} index={i + 1}>
                {step}
              </NumberedStepRow>
            ))}
          </div>
          <p className="ww-sheet__note">
            A new account in a wallet you already own is fine: onchain it has no history. Your main
            account does.
          </p>
        </div>
      )}
    </div>
  )
}

/**
 * The method step of `/withdraw`, and the panel the existing-address and ether.fi sheets open over.
 * Each card opens its branch. A deployment without the swap stack offers the existing address alone.
 */
export function WithdrawMethodScreen() {
  const available = useFreshAddressAvailable()
  const etherfi = useEtherfiAvailable()
  const navigate = useNavigate()
  const config = getConfig()
  const saved = useSavedL1Wallets(Infinity)
  const rated = useWalletPrivacy(saved)
  const [ratedOpen, setRatedOpen] = useState(false)
  const tuple = useOxideTuple()
  const routes = tuple ? bridgeOutChains(tuple) : []
  const l1 = useL1Wallet({ expectedChainId: config.l1ChainId, rpcUrl: config.l1RpcUrl })
  const [bridgingOut, setBridgingOut] = useState(false)
  // Bridging out pays the connected wallet; a click while disconnected waits for the pick.
  const [bridgeOnConnect, setBridgeOnConnect] = useState(false)
  const beginBridgeOut = () => {
    if (l1.account) return setBridgingOut(true)
    setBridgeOnConnect(true)
    void l1.connect()
  }
  useEffect(() => {
    if (!bridgeOnConnect) return
    if (l1.account) {
      setBridgeOnConnect(false)
      setBridgingOut(true)
    } else if (!l1.pickerOpen) setBridgeOnConnect(false)
  }, [bridgeOnConnect, l1.account, l1.pickerOpen])
  // The branches report their own open; the picker reports once it shows on its own.
  const atPicker = useMatch("/withdraw") !== null
  const pickerReported = useRef(false)
  useEffect(() => {
    if (!atPicker || pickerReported.current) return
    pickerReported.current = true
    fireEvent("withdraw_opened", { method: "picker" })
  }, [atPicker])

  return (
    <div className="ww-move-landing">
      <h1>Withdraw</h1>
      {available !== undefined && etherfi !== undefined && (
        <>
          {(available || routes.length > 0) && (
            <div className="ww-move-landing__intro">
              <div className="ww-method-banners">
                {available && (
                  <MethodOption
                    glow="green"
                    title="Withdraw to a fresh address"
                    body="Exit to a new Ethereum address with no history. Add gas simultaneously."
                    testId="withdraw-fresh"
                    onOpen={() => navigate("/withdraw/fresh")}
                  >
                    <IconStack>
                      {WITHDRAWAL_RECEIVE_ASSETS.map((asset) => (
                        <CoinIcon key={asset.id} token={asset} size={26} badge={false} />
                      ))}
                    </IconStack>
                  </MethodOption>
                )}
                {routes.length > 0 && (
                  <MethodOption
                    glow="blue"
                    title="Bridge out privately"
                    body="Exit to another chain. Choose the token and the network it lands on."
                    testId="withdraw-bridge-out"
                    onOpen={beginBridgeOut}
                  >
                    <IconStack>
                      <ChainIcon chainId={config.l1ChainId} name="Ethereum" size={26} />
                      {routes.map(({ chain }) => (
                        <ChainIcon
                          key={chain.chainId}
                          chainId={chain.chainId}
                          name={chain.name}
                          size={26}
                        />
                      ))}
                    </IconStack>
                  </MethodOption>
                )}
              </div>
              {available && <FreshAddressHowTo />}
            </div>
          )}
          {bridgingOut && l1.account && (
            <BridgeOutModal
              routes={routes}
              recipient={l1.account}
              walletName={l1.walletName ?? "Wallet"}
              l1ChainId={config.l1ChainId}
              onEthereum={() => {
                setBridgingOut(false)
                navigate("/withdraw/existing", {
                  state: { recipient: l1.account, alias: l1.walletName ?? undefined, go: true },
                })
              }}
              onFresh={available ? () => navigate("/withdraw/fresh") : undefined}
              onClose={() => setBridgingOut(false)}
            />
          )}
          <section className="ww-move-landing__wallets">
            <div className="ww-move-landing__wallets-head">
              <span>Wallet addresses</span>
            </div>
            <button
              type="button"
              className="zkm-btn-reset zkm-pressable ww-move-landing__new"
              data-testid="withdraw-new-address"
              onClick={() => navigate("/withdraw/existing")}
            >
              <span className="ww-move-landing__plus">
                <Icon name="plus" size={24} color="#fff" />
              </span>
              <span>
                <b>Withdraw to a new address</b>
                <small>
                  <IconStack>
                    <ChainIcon chainId={config.l1ChainId} name="Ethereum" size={16} />
                  </IconStack>
                  1 network
                </small>
              </span>
              <Icon name="chevron-right" size={16} color="var(--text-secondary)" />
            </button>
            {saved.length > 0 && (
              <div className="ww-move-landing__list">
                {saved.map((wallet) => {
                  const privacy = rated.get(wallet.address.toLowerCase())
                  return (
                    <ContactRow
                      key={wallet.address}
                      name={wallet.name}
                      tag={shortL1Addr(wallet.address)}
                      isL1
                      onClick={() =>
                        navigate("/withdraw/existing", {
                          state: { recipient: wallet.address, alias: wallet.name, go: true },
                        })
                      }
                      trailing={
                        privacy && (
                          <PrivacyBadge
                            privacy={privacy}
                            onRated={() => setRatedOpen(true)}
                            onFresh={available ? () => navigate("/withdraw/fresh") : undefined}
                          />
                        )
                      }
                    />
                  )
                })}
              </div>
            )}
            {etherfi && (
              <MethodOption
                icon={<Icon name="bank" size={22} color="#fff" />}
                title="Withdraw to ether.fi"
                body="Fund your ether.fi Cash balance from the address it gives you."
                onOpen={() => navigate("/withdraw/etherfi")}
              >
                <span className="ww-withdraw__tags">
                  <span className="ww-withdraw__tag" data-tone="warning">
                    {ETHERFI_ASSETS_COPY}
                  </span>
                </span>
              </MethodOption>
            )}
          </section>
        </>
      )}
      {ratedOpen && <PrivacyRatedModal onClose={() => setRatedOpen(false)} />}
      <Outlet />
    </div>
  )
}

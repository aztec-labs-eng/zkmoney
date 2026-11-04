import { useEffect, useId, useRef, useState } from "react"
import { useLocation, useMatch, useNavigate } from "react-router-dom"
import { ContactRow, Icon, NumberedStepRow } from "@obsidion/web-ds"
import { getConfig } from "../../config/env"
import { WithdrawMockList, endWithdrawMock, mockWithdraw } from "../../dev/mockWithdraw"
import { etherfiEntryShown } from "../../config/features"
import { fireEvent } from "../../lib/analytics"
import { ChainIcon, IconStack } from "../../ui/ChainIcon"
import { MethodOption } from "../../ui/MethodOption"
import { shortL1Addr } from "../../ui/format"
import { CoinIcon } from "../deposit/DepositAddressSheet"
import { PrivacyBadge, PrivacyRatedModal } from "./PrivacyBadge"
import { useWalletPrivacy } from "./useWalletPrivacy"
import { useSavedL1Wallets } from "./savedL1Wallets"
import { WITHDRAWAL_RECEIVE_ASSETS } from "./withdrawAssets"
import { bridgeOutChains } from "./bridgeOut"
import { preferredBridgeChain } from "../deposit/bridgeChains"
import { useOxideTuple } from "./useOxideTuple"
import { useFreshAddressAvailable } from "./freshAddressAvailability"
import { ETHERFI_ASSETS_COPY, isEtherfiContact, useEtherfiAvailable } from "./etherfi"
import { WithdrawFlow } from "./WithdrawFlow/WithdrawFlow"
import type { WithdrawFlowEntry } from "./WithdrawFlow/WithdrawFlow"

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
    name: "Rabby",
    steps: [
      "Open Rabby and click the address at the top.",
      "Choose Add an address, then Add from current seed phrase.",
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

/** Reports the landing's open once, when it shows without an entry's sheet over it. */
function useReportPickerOpened() {
  const atPicker = useMatch("/withdraw") !== null
  const reported = useRef(false)
  useEffect(() => {
    if (!atPicker || reported.current) return
    reported.current = true
    fireEvent("withdraw_opened", { method: "picker" })
  }, [atPicker])
}

/** Router state that opens `/withdraw` on the flow, preselected. */
export interface WithdrawLocationState {
  withdraw: WithdrawFlowEntry
}

/**
 * `/withdraw`: the entry banners over the saved wallets, each opening `WithdrawFlow`.
 * `/withdraw/fresh`, `/withdraw/bridge` and `/withdraw/etherfi` open it on that entry, and a
 * navigation carrying {@link WithdrawLocationState} opens it at once.
 */
export function WithdrawMethodScreen() {
  // Each dev mock mounts its own landing, so its seeded state starts over.
  const mockKey = import.meta.env.DEV ? useLocation().search : undefined
  const mock = import.meta.env.DEV ? mockWithdraw() : undefined
  // Dev `/withdraw?mock=list`: links to every mocked view. Production drops it.
  if (import.meta.env.DEV && mock?.name === "list") return <WithdrawMockList />
  return <WithdrawLanding key={mockKey} />
}

function WithdrawLanding() {
  // Dev `/withdraw?mock=<view>` (src/dev/mockWithdraw.tsx). Production drops it.
  const mock = import.meta.env.DEV ? mockWithdraw() : undefined
  const freshAvailable = useFreshAddressAvailable()
  const available = mock ? true : freshAvailable
  const config = getConfig()
  const savedWallets = useSavedL1Wallets(Infinity)
  const saved = mock?.saved ?? savedWallets
  const ratings = useWalletPrivacy(savedWallets)
  const rated = mock?.rated ?? ratings
  const [ratedOpen, setRatedOpen] = useState(false)
  const etherfiAvailable = useEtherfiAvailable(etherfiEntryShown && !mock)
  const etherfi = etherfiEntryShown && (mock ? true : etherfiAvailable)
  const tuple = useOxideTuple()
  const routes = mock?.routes ?? (tuple ? bridgeOutChains(tuple) : [])
  const routesKnown = !!mock || tuple !== undefined
  const bridgeStart = preferredBridgeChain(routes.map((route) => route.chain))
  const location = useLocation()
  const navigate = useNavigate()
  const requested = (location.state as WithdrawLocationState | null)?.withdraw
  const [flow, setFlow] = useState<WithdrawFlowEntry | undefined>(mock?.seed?.entry ?? requested)
  const segment = useMatch("/withdraw/:entry")?.params.entry
  // The bridge entry waits for the routes, so it starts on the first bridge chain.
  const routed: WithdrawFlowEntry | undefined =
    segment === "fresh"
      ? {}
      : segment === "bridge" && routesKnown
      ? bridgeStart
        ? { startChainId: bridgeStart.chainId }
        : {}
      : segment === "etherfi"
      ? { start: "etherfi" }
      : undefined
  const entry = routed ?? flow
  // A mock keeps its fakes on `/withdraw` only, so its banners open the flow in place.
  const open = (path: string, next: WithdrawFlowEntry) =>
    mock ? setFlow(next) : navigate(`/withdraw/${path}`)
  // Open on a request that arrives while mounted, and drop it so a reload does not reopen the flow.
  useEffect(() => {
    if (!requested) return
    setFlow(requested)
    navigate(location.pathname + location.search, { replace: true, state: null })
  }, [requested, navigate, location.pathname, location.search])
  useReportPickerOpened()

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
                    onOpen={() => open("fresh", {})}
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
                    onOpen={() => open("bridge", { startChainId: bridgeStart!.chainId })}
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
          {entry && (
            <WithdrawFlow
              key={routed ? segment : "flow"}
              entry={entry}
              routes={routes}
              l1ChainId={config.l1ChainId}
              onClose={() => {
                if (import.meta.env.DEV) endWithdrawMock()
                setFlow(undefined)
                if (routed) navigate("/withdraw", { replace: true })
              }}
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
              onClick={() => setFlow({})}
            >
              <span className="ww-move-landing__plus">
                <Icon name="plus" size={24} color="#fff" />
              </span>
              <span>
                <b>Withdraw to a new address</b>
                <small>
                  <IconStack>
                    <ChainIcon chainId={config.l1ChainId} name="Ethereum" size={16} />
                    {routes.map(({ chain }) => (
                      <ChainIcon
                        key={chain.chainId}
                        chainId={chain.chainId}
                        name={chain.name}
                        size={16}
                      />
                    ))}
                  </IconStack>
                  {routes.length + 1} {routes.length > 0 ? "networks" : "network"}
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
                        setFlow({
                          recipient: wallet.address,
                          name: wallet.name,
                          etherfi: isEtherfiContact(wallet.entry),
                          atAmount: true,
                        })
                      }
                      trailing={
                        privacy && (
                          <PrivacyBadge
                            privacy={privacy}
                            onRated={() => setRatedOpen(true)}
                            onFresh={available ? () => setFlow({}) : undefined}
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
                onOpen={() => open("etherfi", { start: "etherfi" })}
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
    </div>
  )
}

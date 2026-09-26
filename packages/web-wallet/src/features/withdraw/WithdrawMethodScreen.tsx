import { useId, useState, type ReactNode } from "react"
import { useNavigate } from "react-router-dom"
import { GradientText, Icon, NumberedStepRow, PrimaryGradientButton } from "@obsidion/web-ds"
import { useFreshAddressAvailable } from "./freshAddressAvailability"
import { WithdrawHead } from "./WithdrawHead"
import { WithdrawScreen } from "./WithdrawScreen"

type WithdrawMethod = "fresh" | "existing"

const METHOD_ROUTE: Record<WithdrawMethod, string> = {
  fresh: "/withdraw/fresh",
  existing: "/withdraw/existing",
}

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

type GuideWallet = (typeof WALLET_GUIDES)[number]["name"]

function MethodOption({
  icon,
  title,
  body,
  selected,
  onSelect,
  children,
}: {
  icon: "shield-check" | "wallet"
  title: string
  body: string
  selected: boolean
  onSelect: () => void
  children?: ReactNode
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      className="zkm-btn-reset zkm-pressable ww-deposit__connect ww-withdraw-method__option"
      onClick={onSelect}
    >
      <span className="ww-deposit__connect-icon">
        <Icon name={icon} size={24} color="#fff" />
      </span>
      <span className="ww-deposit__connect-text ww-withdraw-method__text">
        <b>{title}</b>
        <span>{body}</span>
        {children}
      </span>
      <Icon
        name="chevron-right"
        size={16}
        color="var(--text-secondary)"
        className="ww-withdraw-method__chevron"
      />
    </button>
  )
}

function FreshAddressHowTo() {
  const [open, setOpen] = useState(false)
  const [wallet, setWallet] = useState<GuideWallet>("MetaMask")
  const bodyId = useId()
  const guide = WALLET_GUIDES.find((g) => g.name === wallet) ?? WALLET_GUIDES[0]
  return (
    <div className="ww-withdraw-method__howto">
      <button
        type="button"
        className="zkm-btn-reset ww-withdraw-method__howto-toggle"
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => setOpen((current) => !current)}
      >
        <span>Need a fresh address? See how to create one.</span>
        <Icon name={open ? "chevron-up" : "chevron-down"} size={16} />
      </button>
      {open && (
        <div id={bodyId} className="ww-withdraw-method__howto-body">
          <div className="ww-withdraw-method__pills" role="tablist" aria-label="Wallet">
            {WALLET_GUIDES.map((g) => (
              <button
                key={g.name}
                type="button"
                role="tab"
                aria-selected={g.name === wallet}
                className="zkm-btn-reset ww-withdraw-method__pill"
                onClick={() => setWallet(g.name)}
              >
                {g.name}
              </button>
            ))}
          </div>
          <div className="ww-withdraw-method__steps" role="tabpanel">
            {guide.steps.map((step, i) => (
              <NumberedStepRow key={step} index={i + 1}>
                {step}
              </NumberedStepRow>
            ))}
          </div>
          <p className="ww-withdraw-method__note">
            A new account in a wallet you already own is fine: onchain it has no history. Your main
            account does.
          </p>
        </div>
      )}
    </div>
  )
}

/**
 * First step of `/withdraw`: pick the fresh-address branch or the existing-address form. A
 * deployment without the swap stack has only the form, so it renders here with no step in front
 * of it.
 */
export function WithdrawMethodScreen() {
  const available = useFreshAddressAvailable()
  const navigate = useNavigate()
  const [method, setMethod] = useState<WithdrawMethod>("fresh")

  if (available === false) return <WithdrawScreen backTo="/" />

  return (
    <div className="ww-panel ww-deposit ww-withdraw ww-withdraw-method">
      <div className="ww-deposit__stealth">
        <WithdrawHead backTo="/" />
        <div className="ww-deposit__fields">
          <h2 className="ww-withdraw-method__title">Select withdrawal method</h2>
          {available && (
            <>
              <div className="ww-withdraw-method__options" role="radiogroup">
                <MethodOption
                  icon="shield-check"
                  title="Withdraw to a fresh address"
                  body="Withdraw to a new address and add gas at the same time. No onchain history connects it back to you."
                  selected={method === "fresh"}
                  onSelect={() => setMethod("fresh")}
                >
                  <span className="ww-withdraw-method__tags">
                    <span className="ww-withdraw-method__tag ww-withdraw-method__tag--private">
                      Fully private
                    </span>
                    <span className="ww-withdraw-method__tag ww-withdraw-method__tag--recommended">
                      <GradientText gradient="brand" size={11} weight={600}>
                        Recommended
                      </GradientText>
                    </span>
                  </span>
                </MethodOption>
                <FreshAddressHowTo />
                <MethodOption
                  icon="wallet"
                  title="Withdraw to an existing address"
                  body="The destination address may have transaction history on the blockchain."
                  selected={method === "existing"}
                  onSelect={() => setMethod("existing")}
                />
              </div>
              <PrimaryGradientButton
                title="Continue"
                onClick={() => navigate(METHOD_ROUTE[method])}
                style={{ width: "100%", height: 48 }}
              />
            </>
          )}
        </div>
      </div>
    </div>
  )
}

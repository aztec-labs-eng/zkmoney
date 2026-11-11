import { useNavigate } from "react-router-dom"
import { GradientText, Icon, TopNavIconButton } from "@obsidion/web-ds"
import { useBack } from "../../../ui/hooks"
import { Modal } from "../../../ui/Modal"
import { useFiatProviders, type FiatProviderStatus } from "../fiatProviders"
import { MethodOption } from "../../../ui/MethodOption/MethodOption"
import copy from "./WithdrawFiatScreen.copy"

/** The fiat step of `/withdraw`: a provider the deployment can't offer shows disabled, with why. */
export function WithdrawFiatScreen() {
  const navigate = useNavigate()
  const close = useBack("/withdraw")
  const providers = useFiatProviders()

  const option = (provider: "peer" | "transak", status: FiatProviderStatus, route: string) => (
    <MethodOption
      icon={<Icon name="bank" size={22} color="#fff" />}
      title={copy[provider].title}
      body={copy[provider].body}
      disabled={status !== "available"}
      onOpen={() => navigate(route)}
    >
      {status !== "available" && (
        <span className="ww-withdraw__tags">
          <span className="ww-withdraw__tag" data-tone="warning">
            {copy.status[status]}
          </span>
        </span>
      )}
    </MethodOption>
  )

  return (
    <Modal variant="bare" label={copy.title} className="ww-deposit-warning" onClose={close}>
      <div className="ww-deposit-warning__close">
        <TopNavIconButton icon="x" ariaLabel={copy.close} onClick={close} />
      </div>
      <div className="ww-sheet__title" style={{ gap: 10 }}>
        <GradientText size={24} weight={700}>
          {copy.title}
        </GradientText>
        <small>{copy.subtitle}</small>
      </div>
      {providers && (
        <div className="ww-paymethods">
          {option("peer", providers.peer, "/withdraw/fiat/peer")}
          {option("transak", providers.transak, "/withdraw/fiat/transak")}
        </div>
      )}
    </Modal>
  )
}

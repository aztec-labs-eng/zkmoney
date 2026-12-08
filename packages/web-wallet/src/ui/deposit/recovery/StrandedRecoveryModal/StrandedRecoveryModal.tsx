import { useState } from "react"
import { isAddress, type Address } from "viem"
import {
  GradientText,
  GradientToggle,
  PrimaryGradientButton,
  SettingsRow,
  TextField,
} from "@zkmoney/design-system"
import { useStore } from "@zkmoney/front-core/react"
import { sourceChainOpener } from "../../../../platform/sourceChain"
import { useSession } from "../../../../session/session"
import { Modal } from "../../../parts/Modal"
import { useScreenFlow } from "../../../parts/useScreenFlow"
import { DepositExitModal } from "../../DepositExitModal/DepositExitModal"
import { FrozenDepositRefundModal } from "../FrozenDepositRefundModal"
import { openStrandedRecoveryFlow } from "@zkmoney/wallet-features/flows/deposit/strandedRecoveryFlow"
import copy from "@zkmoney/wallet-features/deposit/recovery/StrandedRecoveryModal/StrandedRecoveryModal.copy"
import { errorMessage } from "../../../../errors/catalog"

/**
 * Settings entry to recover a token left at one of this wallet's deposit addresses, for a case the
 * deposit's own row does not offer: a token sent after the deposit settled, or one no sweep accepts.
 */
export function StrandedRecoveryModal({ onClose }: { onClose: () => void }) {
  const [sipa, setSipa] = useState("")
  const [token, setToken] = useState("")
  const [previousVersion, setPreviousVersion] = useState(false)
  const session = useSession()
  const networkId = useStore(session.page.networkId)
  const flow = useScreenFlow({}, () =>
    openStrandedRecoveryFlow({
      session,
      networkId: session.page.networkId,
      previousVersion: () => sourceChainOpener(session.page, session.auth),
    }),
  )
  const { checking, failure, found } = useStore(flow.state)

  if (found && "frozen" in found)
    return <FrozenDepositRefundModal found={found} onClose={onClose} />
  if (found) {
    return (
      <DepositExitModal
        record={found.record}
        reason="stranded"
        canSweep={false}
        stranded={found}
        onClose={onClose}
      />
    )
  }

  const valid = isAddress(sipa) && isAddress(token) && !!networkId
  const invalid = (v: string) => (v && !isAddress(v) ? copy.invalidAddress : undefined)

  return (
    <Modal variant="create" label={copy.title} onClose={onClose} className="ww-feedback">
      <GradientText gradient="title" size={24} weight={700} style={{ textAlign: "center" }}>
        {copy.title}
      </GradientText>
      <p className="ww-endpoints__intro">{copy.intro}</p>
      <div className="ww-feedback__body">
        <TextField
          label={copy.depositAddress}
          placeholder={copy.placeholder}
          value={sipa}
          onChange={setSipa}
          error={invalid(sipa)}
        />
        <TextField
          label={copy.tokenAddress}
          placeholder={copy.placeholder}
          value={token}
          onChange={setToken}
          error={invalid(token)}
        />
        <SettingsRow
          label={copy.previousVersion}
          trailing={<GradientToggle isOn={previousVersion} onChange={setPreviousVersion} />}
        />
        {failure !== undefined && (
          <p className="ww-feedback__error" role="alert" data-testid="stranded-error">
            {errorMessage(failure)}
          </p>
        )}
      </div>
      <PrimaryGradientButton
        title={copy.next}
        isLoading={checking}
        isDisabled={!valid || checking}
        onClick={() =>
          void flow.check({ sipa: sipa as Address, token: token as Address, previousVersion })
        }
      />
      <PrimaryGradientButton title={copy.cancel} buttonStyle="secondary" onClick={onClose} />
    </Modal>
  )
}

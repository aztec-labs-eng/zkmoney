import { useNavigate } from "react-router-dom"
import { PrimaryGradientButton } from "@zkmoney/design-system"
import { ActionWaitScreen } from "../parts/ActionWaitScreen"
import copy from "./NameRequiredScreen.copy"

/**
 * Shown in place of a sponsored action the ClaimFPC cannot bill yet. Its open rail admits an
 * account the L1 registry registered, so the action waits for a name (`pending` unset) or for the
 * NamePortal's L1->L2 message to reach the rollup (`pending`). The user reaches this by attempting
 * the action, not before.
 */
export function NameRequiredScreen({ pending }: { pending?: boolean }) {
  const navigate = useNavigate()
  const { title, message } = pending ? copy.pending : copy.required
  return (
    <ActionWaitScreen
      testId={pending ? "registration-pending" : "name-required"}
      title={title}
      message={message}
      action={
        !pending && (
          <PrimaryGradientButton title={copy.register} onClick={() => navigate("/claim")} />
        )
      }
    />
  )
}

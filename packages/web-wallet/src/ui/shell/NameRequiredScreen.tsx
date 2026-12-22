import { useNavigate } from "react-router-dom"
import { PrimaryGradientButton } from "@obsidion/web-ds"
import { ActionWaitScreen } from "../parts/ActionWaitScreen"
import copy from "./NameRequiredScreen.copy"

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

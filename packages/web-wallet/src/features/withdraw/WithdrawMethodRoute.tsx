import { Navigate, useParams } from "react-router-dom"
import { WithdrawScreen } from "./WithdrawScreen"
import { withdrawMethod } from "./withdrawMethods"

/** `/withdraw/:method` — the form for one shortcut; an unknown method returns to the chooser. */
export function WithdrawMethodRoute() {
  const { method: id } = useParams()
  const method = withdrawMethod(id)
  if (!method) return <Navigate to="/withdraw" replace />
  return <WithdrawScreen key={method.id} method={method} />
}

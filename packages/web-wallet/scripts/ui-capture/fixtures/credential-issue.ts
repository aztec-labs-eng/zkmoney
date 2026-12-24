import * as actual from "../../../../wallet-features/src/flows/verified/credentialIssue"
import { flowCancelled } from "../../../../wallet-features/src/operations/flowCancelled"
import { runOperation } from "../../../../wallet-features/src/operations/operations"
import copy from "../../../../wallet-features/src/verified/verified.copy"
import { CREDENTIAL_FLOW } from "../../../../wallet-features/src/flows/verified/verifyFlow"
import { pause } from "./control"
import { TX_HASH } from "./data"
import { verifyFixture } from "./verify-fixture"
export * from "../../../../wallet-features/src/flows/verified/credentialIssue"

const NEVER = new Promise<never>(() => {})

/** The credential's `issue` under a fixture: its Operation sits `local`, sent, or settles. */
export const credentialIssue: typeof actual.credentialIssue = (session, target) => {
  const name = verifyFixture()
  if (!name) return actual.credentialIssue(session, target)
  return (_proof, operationId) =>
    runOperation(
      session,
      flowCancelled(session.page.platform),
      { operationId, flow: CREDENTIAL_FLOW, summary: copy.summary },
      async (op) => {
        if (name === "issuing") return NEVER
        await pause()
        await op.sent(TX_HASH)
        if (name === "sent") return NEVER
        await pause()
      },
    )
}

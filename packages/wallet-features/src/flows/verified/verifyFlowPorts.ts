import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { WalletError, diagnosticText } from "@obsidion/core/errors"
import {
  selectVerifiedRoutes,
  signerKitOf,
  type Page,
  type Session,
  type VerifiedPage,
} from "@obsidion/front-core/headless"
import {
  CredentialPolicyUnusableError,
  readCredentialPolicy,
  type CredentialProof,
} from "@obsidion/sdk"
import copy from "../../verified/verified.copy"
import { credentialIssue, type IssueSession } from "./credentialIssue"
import type { VerifyPorts } from "./verifyTypes"

/** What the verify flow takes of a Session. */
export type VerifySession = IssueSession &
  Pick<Session, "accountRecord"> & { page: VerifiedPage & Pick<Page, "platform"> }

/** Gives a policy that can issue nothing its code. */
function refused(err: unknown): never {
  if (!(err instanceof CredentialPolicyUnusableError)) throw err
  const code = err.reason === "unknown-schema" ? "config.invalid" : "verified.paused"
  throw new WalletError(code, diagnosticText(err), { cause: err })
}

/**
 * The verify flow's ports for the session's account. Null for a visitor, and where the features
 * document has no `verifiedDeposits`, so a view opens the flow only where it is on. The phone shows
 * `purpose` as why the request asks.
 */
export function verifyFlowPorts(
  session: VerifySession,
  purpose: string = copy.request.purpose,
): VerifyPorts<CredentialProof> | null {
  const feature = session.page.config.features.verifiedDeposits
  if (!feature || !session.accountRecord) return null
  const verification = async (signal?: AbortSignal) => {
    const { deployment } = await session.page.chain.oxideDeployment.read(signal)
    const routes = selectVerifiedRoutes(deployment, feature)
    if (!routes)
      throw new WalletError("config.invalid", "no bridge of the deployment takes verified deposits")
    return routes.bridge.verification
  }
  return {
    async open(resume, signal) {
      const [{ credentials, policyId }, { wallet, account }] = await Promise.all([
        verification(signal),
        signerKitOf(session, signal),
      ])
      const policy = await readCredentialPolicy(
        wallet,
        AztecAddress.fromStringUnsafe(credentials),
        policyId,
        account.getAddress(),
      ).catch(refused)
      return session.page.platform.zkPassport.open(
        {
          account: account.getAddress().toString(),
          policy,
          domain: feature.domain,
          devMode: feature.devMode ?? false,
          name: copy.request.name,
          purpose,
          ...(resume !== undefined && { resume }),
        },
        signal,
      )
    },
    async issue(proof, operationId) {
      const { credentials, policyId } = await verification()
      return credentialIssue(session, { credentials, policyId })(proof, operationId)
    },
    operations: session.operations,
    stash: session.page.platform.storage.tabStash,
  }
}

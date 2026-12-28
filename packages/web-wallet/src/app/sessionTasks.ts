/**
 * The web's part of a session: wallet-features' `sessionFront` over the page, with what only the
 * web has and the parts it types itself. `openSession` takes it through its deps, so `session/`
 * imports no feature.
 */
import type { Network } from "@obsidion/core/constants"
import { sessionFront, type FrontPorts } from "@obsidion/wallet-features/flows/sessionFront"
import type { SessionFront } from "@obsidion/wallet-features/flows/sessionTasks"
import type { DemoMode } from "../dev/demoFlag"
import { fixedBugReports } from "../lib/feedback"
import { contractAddresses } from "../session/contractAddresses"
import { signedInAccount } from "../session/session"
import { reloadIfSessionSwitched } from "../session/sessionReload"
import { markWalletOpened } from "../platform/storage/deviceKeys"
import { buildBackupAddDeps, buildBackupFlowDeps } from "./backupPasskeyRuntime"
import type { Page } from "./sessionDeps"
import { signInDeps } from "./signInDeps"

/** What only the web has, which the shared front reads: the web runs every Task group. */
export const webPorts = (demo: Pick<DemoMode, "active">, network: Network): FrontPorts => ({
  catchUp: {
    signInDeps,
    applySnapshot: (session, snapshot) => signedInAccount(session).apply(snapshot),
    reload: reloadIfSessionSwitched,
  },
  demo,
  markWalletOpened,
  fixedBugReports: fixedBugReports(demo, network),
})

/** Builds the web's part of each session over `page`, with `ports`, and adds the parts the web types. */
export function webFront(
  page: Page,
  ports: FrontPorts = webPorts(page.demo, page.config.network),
): SessionFront {
  return (core, account, shared) => {
    const front = {
      allowNonContactRequests: () => page.device.get().allowNonContactRequests,
      ...ports,
    }
    const work = sessionFront(page, front, core, account, shared)
    const { wallet, contractService } = core.deps
    return {
      ...work,
      // Assigned, not spread: a spread would read every part the shared front builds on its first read.
      parts: Object.assign(work.parts, {
        auth: page.auth,
        device: page.device,
        sessionLock: page.sessionLock,
        signup: page.signup,
        pastUser: page.pastUser,
        claims: page.claims,
        onboardingMock: page.onboardingMock,
        demoDepositAddress: page.demoDepositAddress,
        /** The backup passkey's add and rotation deps, over the web's passkey and links. */
        backupPasskeyDeps: { add: buildBackupAddDeps, flow: buildBackupFlowDeps },
        /** The contracts the settings list, read while a view subscribes. */
        contractAddresses: contractAddresses(page.query, { contractService, wallet }),
      }),
    }
  }
}

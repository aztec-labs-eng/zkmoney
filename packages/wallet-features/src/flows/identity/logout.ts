import type { Leaving, Store, Task, WalletPlatform } from "@obsidion/front-core/headless"
import { signOut, type SignOutPage } from "./signOut"

type LogoutPlatform = Pick<WalletPlatform, "session" | "errors">

type LeavingPage = {
  leaving: Store<Leaving>
  tasks: { leave: Task }
  wake(task: Task): Promise<void>
  signup: { clear(): void }
  pastUser: { setVerified(verified: undefined): void }
  platform: LogoutPlatform
}

export async function logout(page: SignOutPage & LeavingPage): Promise<void> {
  const { platform } = page
  page.leaving.set("leaving")
  try {
    await signOut(page)
  } catch (e) {
    page.leaving.set("no")
    platform.errors.logoutFailed(e)
    return
  }
  page.signup.clear()
  page.pastUser.setVerified(undefined)
  platform.session.stopSession()
  page.leaving.set("stopping")
  await page.wake(page.tasks.leave)
}

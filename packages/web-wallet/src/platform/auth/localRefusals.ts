import { WalletError } from "@obsidion/core/errors"
import type { Database } from "@obsidion/front-core"
import { appleRefusedHere, extensionAnswersPasskeys } from "@obsidion/passkey-web"
import { updateLocalRefusals } from "../storage/deviceKeys"

export const LOCAL_REFUSAL_LIMIT = 2

export function countsAsLocalRefusal(err: unknown): boolean {
  if (!(err instanceof WalletError)) return false
  if (err.code === "passkey.providerUnsupported") return err.data?.kind === "manager"
  return err.code === "passkey.laptopRefused" && !appleRefusedHere(err)
}

export const localRefusalsOverLimit = (extension: boolean, refusals: number): boolean =>
  extension && refusals > LOCAL_REFUSAL_LIMIT

export async function countingLocalRefusals<T>(db: Database, creation: Promise<T>): Promise<T> {
  try {
    const made = await creation
    updateLocalRefusals(db, () => 0)
    return made
  } catch (err) {
    if (extensionAnswersPasskeys("create") && countsAsLocalRefusal(err))
      updateLocalRefusals(db, (refusals) => refusals + 1)
    throw err
  }
}

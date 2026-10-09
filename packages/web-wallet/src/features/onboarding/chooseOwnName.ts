import { depositOwed } from "@obsidion/front-core"
import type { ObsidionAccount, ObsidionWallet } from "@obsidion/sdk"
import { getConfig } from "../../config/env"
import { loadWalletIdentity, saveWalletIdentity } from "../identity/walletIdentity"
import { openRegistration } from "./openRegistration"
import { claimTag, collectOnboardingKeys } from "./oxideOnboarding"
import { hasCustody } from "./webRegistration"

/** Replaces the registration still owed its deposit with a claim on `tag`, at a new address. */
export async function chooseOwnName(
  tag: string,
  account: ObsidionAccount,
  wallet: ObsidionWallet,
  earned = false,
): Promise<void> {
  const open = openRegistration()
  const identity = loadWalletIdentity()
  if (
    !open ||
    !identity ||
    open.record.phase !== "awaiting_deposit" ||
    !depositOwed(open.stage) ||
    hasCustody(open.record)
  ) {
    throw new Error("Your first deposit has reached your address, so your name cannot change here.")
  }
  const keys = await collectOnboardingKeys(account)
  await claimTag(tag, keys, getConfig(), wallet, undefined, earned, undefined, open.record)
  await saveWalletIdentity({ ...identity, handle: tag, pending: true })
}

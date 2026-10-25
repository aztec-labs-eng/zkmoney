import { getConfig } from "../../config/env"
import type { SavingsAccount } from "../savings/AccountSwitcher"

/** The account a run pays into: `webMetadataMigrationKey` saves its destination portal as its second segment. */
export const upgradeRunAccount = (run: string): SavingsAccount =>
  run.split("/")[1] === getConfig().oxideProfile.portal.toLowerCase() ? "main" : "savings"

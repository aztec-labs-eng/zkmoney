import type { Pace } from "@obsidion/core/cadence"
import type { WebBootConfig } from "../../config/env"
import { openPage, type Page } from "../sessionDeps"
import { activeNamespace, sessionLoaded } from "../../session/session"
import { openPracticeWalletStore } from "../../platform/storage/walletStorage"
import { writeDeviceKeys } from "../../platform/storage/deviceKeys"
import { practiceReads, practiceShares } from "./practiceSavings"
import { seedBalance, seedIdentityRecords, seedTransactions, seedWithdrawals } from "./seedRecords"
import {
  DEMO_COMPLETE_ADDRESS,
  DEMO_CREDENTIAL_ID,
  demoContacts,
  demoRequests,
  demoTransactions,
  demoWithdrawals,
} from "./demoFixtures"
import { demoDepositAddress } from "./demoDeposit"
import { fakeL1Wallet } from "./fakeL1Wallet"
import { createL1RpcHandler, installL1RpcStub } from "./fakeL1Rpc"

export async function seedPracticeWallet(boot: WebBootConfig, pace: Pace): Promise<Page> {
  await openPracticeWalletStore()
  const scope = `${boot.config.network}:${DEMO_COMPLETE_ADDRESS}`
  const page = openPage(
    { ...boot, config: { ...boot.config, holdings: ["fea-practice-savings"] } },
    {
      primed: practiceReads(Date.now()),
      fixtureBalanceScope: scope,
      pace,
      demoDepositAddress,
      l1Wallet: (deps) => fakeL1Wallet(deps, { chainId: boot.config.l1ChainId }),
    },
  )
  installL1RpcStub(boot.config.l1RpcUrl, createL1RpcHandler(boot.config.l1ChainId))
  await page.device.load()
  await writeDeviceKeys(page.database, {
    storageId: "practice",
    credentialId: DEMO_CREDENTIAL_ID,
    hideBalances: "false",
  })
  const session = page.switchTo(activeNamespace(page.device))
  await seedIdentityRecords(page, session, page.config.rpId, "river-demo")
  await sessionLoaded(session)
  await seedBalance(session, page.config.network, 100n * 10n ** 18n)
  await session.balanceStore!.write(
    scope,
    practiceShares.l2Token,
    25n * 10n ** 18n,
    undefined,
    undefined,
    "sDAI",
  )
  session.milestones.mark("firstBalance")
  await page.chain.savingsPrices.read()
  const mira = { name: "Mira", tag: "mira-demo", address: `0x${"12".repeat(32)}`, verified: true }
  await session.contacts!.addEntries([mira, ...demoContacts()])
  const now = page.now()
  await seedTransactions(
    session,
    demoTransactions(now)
      .filter(
        (row) => row.status === "success" && (row.action === "send" || row.action === "receive"),
      )
      .map((row) =>
        row.action === "receive" && row.from === "bo"
          ? { ...row, from: mira.tag, senderL2Address: mira.address, to: "river-demo" }
          : row,
      ),
  )
  for (const row of demoRequests(now, session.network)) {
    if (row.id === "req_demo_in")
      await session.requests.add({
        ...row,
        contactTag: mira.tag,
        requesterTag: mira.tag,
        requesterAddress: mira.address,
      })
    else if (row.id === "req_demo_out") await session.requests.add(row)
  }
  await seedWithdrawals(
    session,
    demoWithdrawals(now).filter((row) => row.localId === "wdraw_demo_5"),
  )
  return page
}

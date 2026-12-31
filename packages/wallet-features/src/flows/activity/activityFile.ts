import {
  activityCsv,
  activityCsvFileName,
  savingsCsv,
  type ActivityCsvSources,
  type Feed,
  type Session,
} from "@obsidion/front-core/headless"

/**
 * The Activity page's CSV export and its name. Main's holds every row of the account, however much of the list the page has loaded, and
 * every transfer this device made. Savings' holds its moves.
 */
export async function activityFile(
  { transfers, reads }: Pick<Session, "transfers" | "reads">,
  feed: Pick<Feed, "csv" | "savingsCsv">,
  account: "main" | "savings",
  {
    walletToken,
    now,
    ...profile
  }: Pick<ActivityCsvSources, "walletToken" | "chainName" | "readsFills"> & { now: number },
): Promise<{ name: string; csv: string }> {
  const name = activityCsvFileName(new Date(now), account)
  if (account === "savings") return { name, csv: savingsCsv({ ...feed.savingsCsv, walletToken }) }
  const rows = await transfers.all()
  const transactions = [...rows, ...reads.transfers.get().records]
  return { name, csv: activityCsv({ ...feed.csv, ...profile, transactions, walletToken }) }
}

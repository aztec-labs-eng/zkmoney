import type { EngineFailure } from "@obsidion/mobile-engine/protocol"
import { Directory, File, Paths } from "expo-file-system"
import { shareAsync } from "expo-sharing"
import { useEffect, useRef, useState } from "react"
import { Platform } from "react-native"
import type { EngineClient } from "../logic/engineClient/engineClient"

const exportsFolder = () => new Directory(Paths.cache, "exports")

/**
 * Deletes the last export's file. It names who the account paid, so it stays on the phone no longer
 * than a share needs it.
 */
export function clearExports() {
  const folder = exportsFolder()
  if (folder.exists) folder.delete()
}

async function shareFile(name: string, csv: string) {
  clearExports()
  const folder = exportsFolder()
  folder.create()
  const file = new File(folder, name)
  await file.write(csv)
  try {
    await shareAsync(file.uri, { mimeType: "text/csv", dialogTitle: name })
  } finally {
    // Android answers when an app is picked, which may read the file later: the next export or
    // launch deletes it there.
    if (Platform.OS === "ios") clearExports()
  }
}

/**
 * Shares Main's or Savings' whole activity as a CSV file, one export at a time. Leaving the page
 * drops an export the engine page hasn't answered.
 */
export function useActivityExport(engine: EngineClient) {
  const [busy, setBusy] = useState(false)
  /** Why the last export shared nothing, with the page's failure when it gave one. */
  const [problem, setProblem] = useState<{ failure?: EngineFailure }>()
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const share = async (account: "main" | "savings") => {
    if (busy) return
    setBusy(true)
    setProblem(undefined)
    const reply = await engine.request("exportActivity", { account })
    if (!mounted.current) return
    if (reply.ok) await shareFile(reply.value.name, reply.value.csv).catch(() => setProblem({}))
    else setProblem({ failure: reply.failure })
    setBusy(false)
  }
  return { busy, problem, share }
}

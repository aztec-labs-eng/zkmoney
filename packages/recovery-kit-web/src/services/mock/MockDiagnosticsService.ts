import type { DiagnosticsService } from "../types"

export class MockDiagnosticsService implements DiagnosticsService {
  exportBundle(context: Record<string, unknown>): void {
    const bundle = {
      app: "zk.money recovery kit",
      exportedAt: new Date().toISOString(),
      privacy: "identifying values are scrubbed unless expert mode was on at export",
      context,
    }
    const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: "application/json" })
    const url = URL.createObjectURL(blob)
    const a = document.createElement("a")
    a.href = url
    a.download = "recovery-kit-diagnostics.json"
    a.click()
    URL.revokeObjectURL(url)
  }
}

/**
 * U5 — on-device benchmark exporter.
 *
 * Verifies the testable orchestration: provenance assembly from device/build
 * context, md+JSON written to the document dir with deterministic paths, the
 * local-only export (Share opt-in, clipboard), and the absence of any network
 * call. The native file write / share sheet themselves are exercised on-device
 * (their modules are mocked here).
 */
import { describe, it, expect, vi, beforeEach } from "vitest"
import type { BenchmarkReport, BenchmarkSample } from "@obsidion/core/types"
import { Share } from "react-native"

vi.mock("react-native-fs", () => ({
  default: {
    DocumentDirectoryPath: "/docs",
    writeFile: vi.fn().mockResolvedValue(undefined),
    mkdir: vi.fn().mockResolvedValue(undefined),
  },
}))
vi.mock("expo-device", () => ({ modelName: "iPhone17,1", osVersion: "26.4" }))
vi.mock("expo-constants", () => ({
  default: { expoConfig: { extra: { COMMIT_SHA: "fdc3e2078" } } },
}))
vi.mock("expo-clipboard", () => ({ setStringAsync: vi.fn().mockResolvedValue(true) }))
vi.mock("@obsidion/front-core", () => ({
  serializeBenchmarkReport: vi.fn(() => ({ md: "# md-content", json: '{"sample":1}' })),
  serializeBenchmarkSample: vi.fn(() => ({ md: "# tx-md", json: '{"tx":1}' })),
}))
vi.mock("@/config", () => ({ IS_TEST_ACCOUNT: false }))

import RNFS from "react-native-fs"
import * as Clipboard from "expo-clipboard"
import {
  buildBenchmarkProvenance,
  writeAndExportBenchmarkReport,
  copyBenchmarkReportToClipboard,
  writeBenchmarkSampleFile,
  postBenchmarkSample,
} from "@/platform/benchmark/BenchmarkExporter"

const ZERO_PHASES = {
  simTee: 0,
  simPreProve: 0,
  simulation: 0,
  enclave: 0,
  sync: 0,
  userWitgen: 0,
  kernelWitgen: 0,
  proving: 0,
}
function sampleFor(flow: BenchmarkSample["flow"], cold: boolean): BenchmarkSample {
  return { flow, phases: ZERO_PHASES, total: 0, unaccounted: 0, cold, status: "ok" }
}

const report: BenchmarkReport = {
  provenance: {
    buildMode: "release",
    aztecVersion: "4.3.0",
    oxideEnabled: true,
    accountMode: "passkey",
    timestampMs: 1_780_000_000_000,
  },
  summaries: [],
  samples: [],
}

describe("BenchmarkExporter", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    ;(globalThis as Record<string, unknown>).__DEV__ = false
  })

  it("buildBenchmarkProvenance assembles device + build context", () => {
    const p = buildBenchmarkProvenance({
      aztecVersion: "4.3.0",
      oxideEnabled: true,
      timestampMs: 123,
    })
    expect(p.deviceModel).toBe("iPhone17,1")
    expect(p.iosVersion).toBe("26.4")
    expect(p.buildMode).toBe("release") // __DEV__ = false
    expect(p.accountMode).toBe("passkey") // IS_TEST_ACCOUNT = false
    expect(p.commitSha).toBe("fdc3e2078")
    expect(p.aztecVersion).toBe("4.3.0")
    expect(p.oxideEnabled).toBe(true)
    expect(p.timestampMs).toBe(123)
    // soc is not exposed by expo-device → optional field omitted entirely.
    expect("soc" in p).toBe(false)
  })

  it("buildMode tracks __DEV__", () => {
    ;(globalThis as Record<string, unknown>).__DEV__ = true
    const p = buildBenchmarkProvenance({ aztecVersion: "x", oxideEnabled: false, timestampMs: 1 })
    expect(p.buildMode).toBe("debug")
    expect(p.accountMode).toBe("passkey")
  })

  it("writes md + json to the document dir with deterministic paths", async () => {
    const { mdPath, jsonPath } = await writeAndExportBenchmarkReport(report)
    expect(mdPath).toBe("/docs/tx-timing-benchmark-1780000000000.md")
    expect(jsonPath).toBe("/docs/tx-timing-benchmark-1780000000000.json")
    expect(RNFS.writeFile).toHaveBeenCalledWith(mdPath, "# md-content", "utf8")
    expect(RNFS.writeFile).toHaveBeenCalledWith(jsonPath, '{"sample":1}', "utf8")
  })

  it("only opens the share sheet when opts.share is set (local-only, no network)", async () => {
    const shareSpy = vi.spyOn(Share, "share")
    await writeAndExportBenchmarkReport(report)
    expect(shareSpy).not.toHaveBeenCalled()

    await writeAndExportBenchmarkReport(report, { share: true })
    expect(shareSpy).toHaveBeenCalledWith({ message: "# md-content", title: "Tx Timing Benchmark" })
  })

  it("copies the JSON report to the clipboard", async () => {
    await copyBenchmarkReportToClipboard(report)
    expect(Clipboard.setStringAsync).toHaveBeenCalledWith('{"sample":1}')
  })

  it("writes a per-tx file under benchmark/<flow>/ for a non-cold sample", async () => {
    const { mdPath, jsonPath } = await writeBenchmarkSampleFile(
      sampleFor("send", false),
      report.provenance,
      1780000111111,
    )
    expect(RNFS.mkdir).toHaveBeenCalledWith("/docs/benchmark/send")
    expect(mdPath).toBe("/docs/benchmark/send/tx-1780000111111.md")
    expect(jsonPath).toBe("/docs/benchmark/send/tx-1780000111111.json")
    expect(RNFS.writeFile).toHaveBeenCalledWith(mdPath, "# tx-md", "utf8")
    expect(RNFS.writeFile).toHaveBeenCalledWith(jsonPath, '{"tx":1}', "utf8")
  })

  it("folders a cold sample under benchmark/cold-<flow>/", async () => {
    const { mdPath } = await writeBenchmarkSampleFile(
      sampleFor("paylink-create", true),
      report.provenance,
      1780000222222,
    )
    expect(RNFS.mkdir).toHaveBeenCalledWith("/docs/benchmark/cold-paylink-create")
    expect(mdPath).toBe("/docs/benchmark/cold-paylink-create/tx-1780000222222.md")
  })

  it("postBenchmarkSample POSTs flow/cold/ts/md/json to the receiver URL", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 })
    vi.stubGlobal("fetch", fetchMock)
    try {
      await postBenchmarkSample(
        sampleFor("withdraw", false),
        report.provenance,
        "http://10.0.0.5:7331",
        1780000333333,
      )
      expect(fetchMock).toHaveBeenCalledTimes(1)
      const [url, init] = fetchMock.mock.calls[0]!
      expect(url).toBe("http://10.0.0.5:7331")
      expect(init.method).toBe("POST")
      const sent = JSON.parse(init.body)
      expect(sent).toMatchObject({ flow: "withdraw", cold: false, ts: 1780000333333 })
      expect(sent.md).toBe("# tx-md")
      expect(sent.json).toBe('{"tx":1}')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it("postBenchmarkSample throws on a non-ok response (so caller can fall back)", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 500 }))
    try {
      await expect(
        postBenchmarkSample(sampleFor("send", false), report.provenance, "http://x", 1),
      ).rejects.toThrow(/HTTP 500/)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

import React, { useState, useCallback, useEffect } from "react"
import {
  View,
  Text,
  FlatList,
  TouchableOpacity,
  StyleSheet,
  SafeAreaView,
  StatusBar,
} from "react-native"
import type { TestResult } from "./tests/types"
import { runAllTests } from "./tests/runner"

type AppState = "idle" | "running" | "done"

export default function App() {
  const [state, setState] = useState<AppState>("idle")
  const [results, setResults] = useState<TestResult[]>([])

  const handleRun = useCallback(async () => {
    // Early heartbeat for the CI marker scrape: SRS init takes minutes,
    // so the workflow's smoke gate needs something to see right away.
    console.log("[BBRN_TESTER] START")
    setState("running")
    setResults([])
    let last: TestResult[] = []
    try {
      await runAllTests((partial) => {
        last = partial
        setResults(partial)
      })
    } catch (err: any) {
      const fatal: TestResult = {
        name: "FATAL",
        category: "runner",
        status: "fail",
        error: err.message,
      }
      last = [...last, fatal]
      setResults((prev) => [...prev, fatal])
    }
    setState("done")
    // Machine-scrapable summary for automated simulator log tailing.
    const pass = last.filter((r) => r.status === "pass").length
    const fail = last.filter((r) => r.status === "fail").length
    console.log(
      `[BBRN_TESTER] ALL_TESTS_DONE pass=${pass} fail=${fail} total=${last.length}`,
    )
    for (const r of last) {
      if (r.status === "fail") {
        console.log(
          `[BBRN_TESTER] FAIL ${r.category}/${r.name} error=${r.error ?? ""}`,
        )
      }
    }
  }, [])

  // Auto-run on mount so the parity check can be driven by the simulator
  // without a manual tap.
  useEffect(() => {
    const t = setTimeout(() => {
      handleRun()
    }, 1000)
    return () => clearTimeout(t)
  }, [handleRun])

  const passCount = results.filter((r) => r.status === "pass").length
  const failCount = results.filter((r) => r.status === "fail").length
  const totalCount = results.length

  const renderItem = useCallback(({ item }: { item: TestResult }) => {
    const icon = item.status === "pass" ? "PASS" : item.status === "fail" ? "FAIL" : "..."
    const color = item.status === "pass" ? "#4CAF50" : item.status === "fail" ? "#F44336" : "#999"
    return (
      <View style={styles.row}>
        <Text style={[styles.icon, { color }]}>[{icon}]</Text>
        <View style={styles.rowContent}>
          <Text style={styles.testName}>{item.name}</Text>
          {item.durationMs != null && (
            <Text style={styles.timing}>{item.durationMs}ms</Text>
          )}
          {item.error && <Text style={styles.error}>{item.error}</Text>}
          {item.status === "fail" && item.expected && (
            <Text style={styles.diff} numberOfLines={2}>
              exp: {item.expected?.substring(0, 40)}...{"\n"}
              got: {item.actual?.substring(0, 40)}...
            </Text>
          )}
        </View>
      </View>
    )
  }, [])

  return (
    <SafeAreaView style={styles.container}>
      <StatusBar barStyle="light-content" />
      <View style={styles.header}>
        <Text style={styles.title}>bb-rn.js Parity Tests</Text>
        <Text style={styles.subtitle}>WASM vs JSI conformance</Text>
      </View>

      <View style={styles.summary}>
        <Text style={styles.summaryText}>
          {state === "idle"
            ? "Ready to run"
            : state === "running"
              ? `Running... ${totalCount} completed`
              : `Done: ${passCount} passed, ${failCount} failed / ${totalCount} total`}
        </Text>
        <TouchableOpacity
          style={[styles.button, state === "running" && styles.buttonDisabled]}
          onPress={handleRun}
          disabled={state === "running"}
        >
          <Text style={styles.buttonText}>
            {state === "running" ? "Running..." : "Run Tests"}
          </Text>
        </TouchableOpacity>
      </View>

      <FlatList
        data={results}
        keyExtractor={(item, index) => `${item.category}-${item.name}-${index}`}
        renderItem={renderItem}
        style={styles.list}
        contentContainerStyle={styles.listContent}
      />
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: "#1a1a2e" },
  header: { padding: 20, paddingBottom: 10 },
  title: { fontSize: 24, fontWeight: "bold", color: "#fff" },
  subtitle: { fontSize: 14, color: "#888", marginTop: 4 },
  summary: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 20,
    paddingVertical: 12,
    backgroundColor: "#16213e",
  },
  summaryText: { color: "#ccc", fontSize: 14, flex: 1 },
  button: {
    backgroundColor: "#0f3460",
    paddingHorizontal: 20,
    paddingVertical: 10,
    borderRadius: 8,
  },
  buttonDisabled: { opacity: 0.5 },
  buttonText: { color: "#e94560", fontWeight: "bold", fontSize: 14 },
  list: { flex: 1 },
  listContent: { paddingBottom: 40 },
  row: {
    flexDirection: "row",
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: "#2a2a4a",
  },
  icon: { fontFamily: "Courier", fontSize: 13, fontWeight: "bold", width: 54 },
  rowContent: { flex: 1 },
  testName: { color: "#ddd", fontSize: 13 },
  timing: { color: "#666", fontSize: 11, marginTop: 2 },
  error: { color: "#F44336", fontSize: 11, marginTop: 2 },
  diff: { color: "#FFA726", fontSize: 10, marginTop: 2, fontFamily: "Courier" },
})

import type { EngineFailure, EngineState } from "@obsidion/mobile-engine/protocol"
import { useCallback, useEffect, useState, useSyncExternalStore } from "react"
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native"
import type { EngineClient } from "./engineClient"
import { copy } from "./EngineScreen.copy"
import { color, radius, space, typography } from "./theme"
import { card, Debug, Failure, Header, pressable, Screen, shortAddress, TextButton } from "./ui"

interface Block {
  value?: number
  loading: boolean
  failure?: EngineFailure
}

const STATUS_COLOR: Record<EngineState["wallet"], string> = {
  loading: color.accentOrange,
  ready: color.accentGreen,
  failed: color.accentPink,
}

/** The native prover leaves bb.js no proof to make, so the page's threads say nothing then. */
function proving({ prover, threads }: EngineState): string {
  if (prover === "native") return copy.nativeProver
  return threads ? copy.threads.on : copy.threads.off
}

/** The last boot failure, kept while the page tries again, so the status does not flicker. */
function useLastFailure(state: EngineState | undefined): EngineFailure | undefined {
  const [last, setLast] = useState<EngineFailure>()
  const next = state?.wallet === "ready" ? undefined : state?.failure ?? last
  if (next !== last) setLast(next)
  return next
}

interface Props {
  engine: EngineClient
  /** Why the app cannot host the page. */
  notHosted?: string
  /** Set when another screen opened this one. */
  onClose?(): void
}

/** Shows what the wallet page reports and, once its wallet is ready, the newest block. */
export function EngineScreen({ engine, notHosted, onClose }: Props) {
  const state = useSyncExternalStore(engine.subscribe, engine.getState)
  const failure = useLastFailure(state)
  const [block, setBlock] = useState<Block>({ loading: false })
  const ready = state?.wallet === "ready"

  const refresh = useCallback(async () => {
    setBlock((now) => ({ ...now, loading: true }))
    const reply = await engine.request("blockNumber", null)
    setBlock((now) =>
      reply.ok
        ? { value: reply.value, loading: false }
        : { value: now.value, loading: false, failure: reply.failure },
    )
  }, [engine])

  useEffect(() => {
    if (ready) void refresh()
  }, [ready, refresh])

  const wallet = failure ? "failed" : state?.wallet ?? "loading"

  return (
    <Screen>
      <Header title={copy.title} lead={copy.subtitle} />

      <View style={styles.card}>
        {notHosted ? (
          <>
            <Status color={color.accentPink} label={copy.notHosted} />
            <Debug text={notHosted} />
          </>
        ) : (
          <>
            <Status
              color={STATUS_COLOR[wallet]}
              label={copy.wallet[wallet]}
              busy={wallet === "loading"}
            />
            {failure && (
              <>
                <Failure failure={failure} />
                <Text style={styles.muted}>{copy.retrying}</Text>
              </>
            )}
          </>
        )}
      </View>

      <View style={styles.rows}>
        <Row
          label={copy.rows.network}
          value={state && (copy.network[state.network] ?? state.network)}
        />
        <Row
          label={copy.rows.rollup}
          value={state?.rollupAddress && shortAddress(state.rollupAddress)}
        />
        <Row label={copy.rows.identity} value={state?.identity && copy.identity[state.identity]} />
        <Row label={copy.rows.store} value={state?.store && copy.store[state.store]} />
        <Row label={copy.rows.proving} value={state && proving(state)} />
        <Row label={copy.rows.build} value={state?.build} last />
      </View>

      {ready && (
        <View style={styles.card}>
          <View style={styles.blockRow}>
            <View
              style={styles.blockText}
              accessible
              accessibilityLabel={`${copy.block}, ${block.value ?? copy.noneSpoken}`}
            >
              <Text style={styles.label}>{copy.block}</Text>
              <Text style={styles.blockValue}>{block.value ?? copy.none}</Text>
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={copy.refresh}
              accessibilityState={{ busy: block.loading }}
              disabled={block.loading}
              onPress={() => void refresh()}
              style={({ pressed }) => [styles.button, pressed && pressable.pressed]}
            >
              <Text style={[styles.buttonLabel, block.loading && pressable.hidden]}>
                {copy.refresh}
              </Text>
              {block.loading && (
                <ActivityIndicator style={StyleSheet.absoluteFill} color={color.textPrimary} />
              )}
            </Pressable>
          </View>
          {block.failure && <Failure failure={block.failure} />}
        </View>
      )}

      {onClose && <TextButton label={copy.done} onPress={onClose} />}
    </Screen>
  )
}

function Status({ color: dot, label, busy }: { color: string; label: string; busy?: boolean }) {
  return (
    <View style={styles.status} accessible accessibilityRole="text" accessibilityState={{ busy }}>
      <View style={styles.mark}>
        {busy ? (
          <ActivityIndicator color={dot} />
        ) : (
          <View style={[styles.dot, { backgroundColor: dot }]} />
        )}
      </View>
      <Text style={styles.statusLabel}>{label}</Text>
    </View>
  )
}

function Row({ label, value, last }: { label: string; value?: string; last?: boolean }) {
  return (
    <View
      style={[styles.row, !last && styles.rowDivider]}
      accessible
      accessibilityLabel={`${label}, ${value ?? copy.noneSpoken}`}
    >
      <Text style={styles.label}>{label}</Text>
      <Text style={styles.rowValue}>{value ?? copy.none}</Text>
    </View>
  )
}

const styles = StyleSheet.create({
  label: { ...typography.body, color: color.textSecondary },
  muted: { ...typography.body, color: color.textMuted },
  card: { ...card, paddingVertical: space[16], gap: space[8] },
  rows: { ...card, paddingVertical: space[4] },
  status: { flexDirection: "row", alignItems: "center", gap: space[8] },
  // As wide as the spinner, so the label stays put when the dot replaces it.
  mark: { width: 20, alignItems: "center" },
  dot: { width: space[12], height: space[12], borderRadius: radius.full },
  statusLabel: { ...typography.titleSm, color: color.textPrimary, flexShrink: 1 },
  // Wraps, so at a large text size a value that does not fit drops below its label.
  row: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "baseline",
    columnGap: space[16],
    paddingVertical: space[12],
  },
  rowDivider: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: color.borderHairline,
  },
  rowValue: { ...typography.bodyMed, color: color.textPrimary, flexGrow: 1, textAlign: "right" },
  blockRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space[16] },
  blockText: { flexGrow: 1, gap: space[4] },
  blockValue: { ...typography.titleMd, color: color.textPrimary },
  button: {
    minHeight: 44,
    paddingHorizontal: space[24],
    borderRadius: radius.full,
    backgroundColor: color.surfaceStrong,
    alignItems: "center",
    justifyContent: "center",
  },
  buttonLabel: { ...typography.cardTitle, color: color.textPrimary },
})

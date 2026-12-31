import type { EngineContact, EngineFailure } from "@obsidion/mobile-engine/protocol"
import { CameraView, useCameraPermissions } from "expo-camera"
import { useEffect, useRef, useState } from "react"
import {
  AppState,
  KeyboardAvoidingView,
  Linking,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  View,
  type ScrollViewInstance,
} from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import {
  Button,
  Field,
  GradientSpinner,
  haptic,
  PinnedHead,
  ScreenHeader,
  space,
  Text,
  themedStyles,
  useHeadInset,
  usePageSides,
  Viewfinder,
} from "@obsidion/mobile-ds"
import type { EngineClient } from "../../logic/engineClient/engineClient"
import { afterScan, cameraStep, type Missing } from "../../logic/scan/scan"
import { ReportAction } from "../ReportAction/ReportAction"
import { copy } from "./ScanScreen.copy"

/** What covers the camera: nothing while it scans, else the code being read or what came of it. */
type Shown =
  | { kind: "scanning" }
  | { kind: "reading" }
  /** `failure`: the page gave no reading. */
  | { kind: "problem"; message: string; failure?: EngineFailure }
  | { kind: "missing"; feature: Missing }

/**
 * The scanner the top bar opens: the camera, and a field to paste a link or @tag into. The page
 * reads the code; a tag opens Send, a saved contact opens their page, and a paylink or a request
 * link opens its sheet.
 */
export function ScanScreen({
  engine,
  contacts,
  onClose,
  onSend,
  onContact,
  onLink,
}: {
  engine: EngineClient
  contacts: readonly EngineContact[]
  onClose(): void
  onSend(tag: string): void
  onContact(contact: EngineContact): void
  /** Opens the sheet of the paylink or the request link the page holds as `id`. */
  onLink(link: { kind: "paylink" | "request" | "split"; id: string }): void
}) {
  const styles = useStyles()
  const insets = useSafeAreaInsets()
  const sides = usePageSides()
  const scrollView = useRef<ScrollViewInstance>(null)
  const [headInset, onHeadInset] = useHeadInset()
  const [permission, ask, recheck] = useCameraPermissions()
  const [broken, setBroken] = useState(false)
  const [shown, setShown] = useState<Shown>({ kind: "scanning" })
  const [text, setText] = useState("")
  const step = cameraStep(permission, broken)
  const scanning = step === "live" && shown.kind === "scanning"

  useEffect(() => {
    if (permission?.status === "undetermined") void ask()
  }, [permission?.status, ask])
  // Back from Settings, the answer may have changed.
  useEffect(() => {
    const listener = AppState.addEventListener("change", (next) => {
      if (next === "active") void recheck()
    })
    return () => listener.remove()
  }, [recheck])

  // A reading that ends after the scanner closed plays nothing.
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  // The camera reports a code many times a second: one reading at a time.
  const reading = useRef(false)
  const read = async (scanned: string) => {
    if (reading.current) return
    reading.current = true
    setShown({ kind: "reading" })
    const next = afterScan(await engine.request("readScan", { text: scanned }), contacts)
    reading.current = false
    if (next.kind === "send") onSend(next.tag)
    else if (next.kind === "contact") onContact(next.contact)
    else if (next.kind === "paylink" || next.kind === "request" || next.kind === "split")
      onLink(next)
    else {
      if (mounted.current) haptic("failure")
      if (next.kind === "missing") setShown(next)
      else setShown({ kind: "problem", message: copy.problem[next.problem], failure: next.failure })
    }
  }
  // The camera's catch, not a pasted code's: the person holds the phone up and can stop.
  const scanned = (data: string) => {
    if (!reading.current) haptic("caught")
    void read(data)
  }
  const submit = (value: string) => {
    if (value.trim()) void read(value)
  }
  const again = () => setShown({ kind: "scanning" })

  const cover =
    shown.kind === "reading" ? (
      <>
        <GradientSpinner />
        <Text tone="secondary" align="center" accessibilityLiveRegion="polite">
          {copy.reading}
        </Text>
      </>
    ) : shown.kind === "problem" ? (
      <>
        <Text align="center" accessibilityRole="alert">
          {shown.message}
        </Text>
        {shown.failure && (
          <ReportAction failure={shown.failure} title={shown.message} reports={engine.reports} />
        )}
        <Button buttonStyle="secondary" title={copy.again} onPress={again} />
      </>
    ) : shown.kind === "missing" ? (
      <>
        <Text variant="heading" align="center" accessibilityRole="header">
          {copy.missing.title}
        </Text>
        <Text tone="secondary" align="center">
          {copy.missing[shown.feature]}
        </Text>
        <Button buttonStyle="secondary" title={copy.again} onPress={again} />
      </>
    ) : step === "asking" ? (
      <Text tone="secondary" align="center">
        {copy.asking}
      </Text>
    ) : step === "allow" || step === "settings" ? (
      <>
        <Text variant="heading" align="center" accessibilityRole="header">
          {copy.off.title}
        </Text>
        <Text tone="secondary" align="center">
          {step === "allow" ? copy.off.allow : copy.off.settings}
        </Text>
        <Button
          buttonStyle="secondary"
          title={step === "allow" ? copy.off.allowButton : copy.off.settingsButton}
          onPress={() => void (step === "allow" ? ask() : Linking.openSettings())}
        />
      </>
    ) : step === "none" ? (
      <Text tone="secondary" align="center">
        {copy.none}
      </Text>
    ) : undefined

  return (
    <Modal
      visible
      animationType="slide"
      presentationStyle="fullScreen"
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : "height"}
        style={styles.screen}
      >
        <PinnedHead scrollView={scrollView} onInset={onHeadInset}>
          <ScrollView
            ref={scrollView}
            contentContainerStyle={[
              styles.body,
              {
                paddingTop: insets.top + headInset,
                paddingBottom: insets.bottom + space[16],
                paddingLeft: sides.left,
                paddingRight: sides.right,
              },
            ]}
            keyboardShouldPersistTaps="handled"
          >
            <ScreenHeader title={copy.title} backLabel={copy.close} onBack={onClose} closes />
            <Viewfinder corners={scanning} cover={cover}>
              {step === "live" && (
                <CameraView
                  style={StyleSheet.absoluteFill}
                  facing="back"
                  active={scanning}
                  barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
                  onBarcodeScanned={scanning ? ({ data }) => scanned(data) : undefined}
                  onMountError={() => setBroken(true)}
                />
              )}
            </Viewfinder>
            {scanning && (
              <Text tone="secondary" align="center">
                {copy.hint}
              </Text>
            )}
            <View style={styles.paste}>
              <Field
                label={copy.paste.label}
                placeholder={copy.paste.placeholder}
                value={text}
                onChangeText={setText}
                onSubmitEditing={({ nativeEvent }) => submit(nativeEvent.text)}
                autoCapitalize="none"
              />
              <Button
                buttonStyle="secondary"
                title={copy.paste.submit}
                isDisabled={!text.trim() || shown.kind === "reading"}
                onPress={() => submit(text)}
              />
            </View>
          </ScrollView>
        </PinnedHead>
      </KeyboardAvoidingView>
    </Modal>
  )
}

const useStyles = themedStyles(({ color }) => ({
  screen: { flex: 1, backgroundColor: color.canvas },
  body: { flexGrow: 1, gap: space[24] },
  paste: { gap: space[12], marginTop: "auto" },
}))

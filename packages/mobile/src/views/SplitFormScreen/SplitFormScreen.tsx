import type { EngineSplitForm } from "@obsidion/mobile-engine/protocol"
import { useEffect, useRef, useState, useSyncExternalStore } from "react"
import { StyleSheet, View } from "react-native"
import {
  Announced,
  Button,
  Field,
  GradientSpinner,
  ScreenHeader,
  Text,
  space,
} from "@obsidion/mobile-ds"
import errors from "@obsidion/wallet-features/errorCatalog.copy"
import copy from "@obsidion/wallet-features/splits/SplitFormScreen/SplitFormScreen.copy"
import { useEchoed } from "../../hooks/useEchoed"
import type { EngineClient, WalletAccount } from "../../logic/engineClient/engineClient"
import {
  NO_PLACE_KEYS,
  cutToBytes,
  splitFailureWords,
  syncPlaceKeys,
  type PlaceKeyState,
} from "../../logic/splits/splits"
import { copy as failureCopy } from "../FailureMessage/FailureMessage.copy"
import type { Act } from "./SplitFormFields"
import { CustomSplit, EvenSplit } from "./SplitPlaces"
import { SplitWaysStep } from "./SplitWaysStep"

interface Props {
  engine: EngineClient
  account: WalletAccount
  /** The bill the form opens on, such as Request link's amount and note. */
  total?: string
  note?: string
  onBack(): void
  /** The split was created: its page shows in the form's place. */
  onCreated(index: number): void
  /** Opens a way to pay's sheet: a saved way's, or a new one's. */
  onWay(id?: number): void
}

/**
 * Split a bill, as the web's form: the bill and who pays what, then how they can pay. Create link
 * saves the split and opens its page. The page holds the form, and the screen draws it.
 */
export function SplitFormScreen({ engine, account, total, note, onBack, onCreated, onWay }: Props) {
  const forms = engine.store("splitForm")
  const form = useSyncExternalStore(forms.subscribe, forms.get)
  const [bill] = useState({ total, note })
  useEffect(() => {
    void engine.request("splitFormAction", { action: "open", ...bill })
    return () => void engine.request("splitFormAction", { action: "close" })
  }, [engine, bill])
  const created = form?.created?.index
  const shown = useRef<number>(undefined)
  useEffect(() => {
    if (created === undefined || shown.current === created) return
    shown.current = created
    onCreated(created)
  })
  const act: Act = (action) => engine.request("splitFormAction", action)

  // Stable row keys across place renames and mid-list removals, so removing row 0 never reuses
  // its `useEchoed` inputs for row 1.
  const [placeKeys, setPlaceKeys] = useState<PlaceKeyState>(NO_PLACE_KEYS)
  const custom = !!form?.custom
  const syncedKeys = syncPlaceKeys(placeKeys, form?.places.length ?? 0, custom)
  if (syncedKeys !== placeKeys) setPlaceKeys(syncedKeys)
  const removePlace = (index: number) => {
    if (!custom) {
      void act({ action: "remove", place: index })
      return
    }
    const token = { index }
    setPlaceKeys((prev) => ({ ...prev, pendingRemoves: [...prev.pendingRemoves, token] }))
    void engine.request("splitFormAction", { action: "remove", place: index }).then((reply) => {
      if (!reply.ok) {
        setPlaceKeys((prev) => ({
          ...prev,
          pendingRemoves: prev.pendingRemoves.filter((item) => item !== token),
        }))
      }
    })
  }

  if (!form)
    return (
      <>
        <ScreenHeader title={copy.title} backLabel={copy.back} onBack={onBack} />
        <View style={styles.wait}>
          <GradientSpinner />
        </View>
      </>
    )
  const failure =
    form.failure &&
    splitFailureWords(form.failure, copy.notCreated, failureCopy, errors["contact.unregistered"])
  const failed = failure && <Announced tone="bad">{failure}</Announced>
  if (form.step === "ways")
    return (
      <SplitWaysStep
        form={form}
        engine={engine}
        failed={failed}
        onBack={() => {
          if (!form.creating) void act({ action: "back" })
        }}
        onWay={onWay}
        onShow={(id, on) => act({ action: "way", id, on })}
        onCreate={() => act({ action: "create" })}
      />
    )
  return (
    <>
      <ScreenHeader title={copy.title} backLabel={copy.back} onBack={onBack} />
      <Bill form={form} act={act} />
      {form.custom ? (
        <CustomSplit
          form={form}
          engine={engine}
          account={account}
          placeKeys={syncedKeys.ids}
          onRemove={removePlace}
          act={act}
        />
      ) : (
        <EvenSplit
          form={form}
          engine={engine}
          account={account}
          placeKeys={syncedKeys.ids}
          onRemove={removePlace}
          act={act}
        />
      )}
      <View style={styles.foot}>
        {failed}
        <Button
          title={copy.continue}
          isDisabled={!form.figures.ready}
          onPress={() => act({ action: "next" })}
        />
      </View>
    </>
  )
}

/** The bill's total and its note. */
function Bill({ form, act }: { form: EngineSplitForm; act: Act }) {
  const [total, setTotal] = useEchoed(form.total, (value) => act({ action: "total", value }))
  const [note, setNote] = useEchoed(form.note, (value) => act({ action: "note", value }))
  return (
    <>
      <Field
        label={copy.total}
        leading="$"
        value={total}
        onChangeText={setTotal}
        placeholder="0.00"
        keyboardType="decimal-pad"
        trailing={
          <Text variant="bodyMed" tone="secondary">
            {copy.unit}
          </Text>
        }
      />
      <Field
        label={copy.note}
        value={note}
        onChangeText={(text) => setNote(cutToBytes(text, form.noteMax))}
        placeholder={copy.notePlaceholder}
        autoCapitalize="sentences"
        autoCorrect
      />
    </>
  )
}

const styles = StyleSheet.create({
  wait: { alignItems: "center", paddingVertical: space[40] },
  // The buttons sit at the foot of the page, as Request link's do.
  foot: { flexGrow: 1, justifyContent: "flex-end", gap: space[12] },
})

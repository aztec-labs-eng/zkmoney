import type { EngineSplitForm } from "@obsidion/mobile-engine/protocol"
import { useSyncExternalStore, type ReactNode } from "react"
import { StyleSheet, View } from "react-native"
import {
  BrandTile,
  Button,
  Disc,
  GroupLabel,
  ListRow,
  ScreenHeader,
  Text,
  TextButton,
  size,
  space,
} from "@obsidion/mobile-ds"
import waysCopy from "@obsidion/wallet-features/payDetails/PayWaysEditor/PayWaysEditor.copy"
import copy from "@obsidion/wallet-features/splits/SplitFormScreen/SplitFormScreen.copy"
import type { EngineClient } from "../../logic/engineClient/engineClient"
import { fill } from "../../logic/fill/fill"
import { copy as own } from "./SplitFormScreen.copy"

interface Props {
  form: EngineSplitForm
  engine: EngineClient
  failed: ReactNode
  onBack(): void
  onWay(id?: number): void
  onShow(id: number, on: boolean): void
  onCreate(): void
}

/** How can they pay: zk.money and any wallet always, then the saved ways, each on or off. */
export function SplitWaysStep({ form, engine, failed, onBack, onWay, onShow, onCreate }: Props) {
  const store = engine.store("payWays")
  const ways = useSyncExternalStore(store.subscribe, store.get)
  const creating = form.creating
  return (
    <>
      <ScreenHeader title={copy.howTheyPay} backLabel={copy.back} onBack={onBack} />
      <View
        style={styles.waysBody}
        pointerEvents={creating ? "none" : "auto"}
        accessibilityElementsHidden={creating}
        importantForAccessibility={creating ? "no-hide-descendants" : "auto"}
      >
        <View style={styles.section}>
          <GroupLabel>{waysCopy.alwaysOn}</GroupLabel>
          <View style={styles.rows}>
            <ListRow
              leading={<BrandTile size={size.optionMark} />}
              title={waysCopy.zkMoney}
              subtitle={waysCopy.private}
            />
            <ListRow
              leading={<Disc icon="wallet" shape="tile" size={size.optionMark} />}
              title={waysCopy.anyWallet}
              subtitle={waysCopy.anyWalletNote}
            />
          </View>
        </View>
        <View style={styles.section}>
          <GroupLabel>{waysCopy.otherWays}</GroupLabel>
          <View style={styles.rows}>
            {ways?.ways.map((way) => (
              <ListRow
                key={way.id}
                leading={
                  <Disc
                    {...(way.kind === "bank" ? { icon: "bank" } : { letter: way.name.slice(0, 1) })}
                    shape="tile"
                    size={size.optionMark}
                  />
                }
                accessibilityLabel={fill(waysCopy.showWay, { name: way.title })}
                toggle={{ on: form.ways.includes(way.id), onChange: (on) => onShow(way.id, on) }}
              >
                <View style={styles.grow}>
                  <Text variant="label" numberOfLines={1}>
                    {way.title}
                  </Text>
                  <Text variant="caption" tone="secondary" numberOfLines={1}>
                    {way.detail}
                  </Text>
                </View>
                {way.draft && (
                  <TextButton
                    label={waysCopy.edit}
                    accessibilityLabel={fill(waysCopy.editWay, { name: way.title })}
                    onPress={() => onWay(way.id)}
                  />
                )}
              </ListRow>
            ))}
            {ways?.full ? (
              <Text variant="caption" tone="secondary">
                {waysCopy.full}
              </Text>
            ) : (
              <ListRow
                dashed
                leading={<Disc icon="plus" shape="tile" size={size.optionMark} />}
                title={waysCopy.addWay}
                onPress={() => onWay()}
              />
            )}
          </View>
          <Text variant="caption" tone="secondary">
            {waysCopy.note}
          </Text>
          {ways?.publishing && (
            <Text variant="caption" tone="secondary">
              {own.publishing}
            </Text>
          )}
        </View>
      </View>
      <View style={styles.foot}>
        {failed}
        <Button title={copy.createLink} busy={creating} onPress={onCreate} />
      </View>
    </>
  )
}

const styles = StyleSheet.create({
  waysBody: { gap: space[24] },
  section: { gap: space[8] },
  rows: { gap: space[8] },
  grow: { flex: 1, minWidth: 0 },
  // The buttons sit at the foot of the page, as Request link's do.
  foot: { flexGrow: 1, justifyContent: "flex-end", gap: space[12] },
})

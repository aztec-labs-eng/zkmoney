import type { EngineSplitForm, SplitFormPlace } from "@obsidion/mobile-engine/protocol"
import { StyleSheet, View } from "react-native"
import {
  Avatar,
  Disc,
  ListRow,
  RoundButton,
  Text,
  TextButton,
  radius,
  size,
  space,
  usePalette,
} from "@obsidion/mobile-ds"
import copy from "@obsidion/wallet-features/splits/SplitFormScreen/SplitFormScreen.copy"
import type { EngineClient, WalletAccount } from "../../logic/engineClient/engineClient"
import { fill } from "../../logic/fill/fill"
import { SplitAddPayerRow } from "./SplitAddPayerRow"
import {
  AmountInput,
  FieldLabel,
  FillIn,
  NameInput,
  figure,
  fillNodes,
  type Act,
} from "./SplitFormFields"

export interface PlacesListProps {
  form: EngineSplitForm
  engine: EngineClient
  account: WalletAccount
  placeKeys: readonly number[]
  onRemove(index: number): void
  act: Act
}

/** An even split: how many people, what each pays, and who they are. */
export function EvenSplit({ form, engine, account, placeKeys, onRemove, act }: PlacesListProps) {
  const { color } = usePalette()
  const { figures } = form
  const last = form.places[form.places.length - 1]
  const canFewer = form.places.length > 1 && !!last && "open" in last.payer
  return (
    <>
      <View style={styles.section}>
        {/* First, where Custom has Split evenly, so a second tap at the same spot undoes it. */}
        <View style={styles.summary}>
          <FieldLabel grow>{copy.people}</FieldLabel>
          <TextButton
            label={copy.setCustom}
            tone="link"
            onPress={() => act({ action: "custom" })}
          />
        </View>
        <View style={[styles.stepper, { backgroundColor: color.tile }]}>
          <Text variant="bodyMed" style={styles.grow}>
            {fill(copy.peopleCount, { count: String(form.places.length + 1) })}
          </Text>
          <RoundButton
            icon="minus"
            label={copy.fewer}
            size={size.sheetButton}
            iconSize={16}
            tone="control"
            disabled={!canFewer}
            onPress={() => act({ action: "fewer" })}
          />
          <RoundButton
            icon="plus"
            label={copy.more}
            size={size.sheetButton}
            iconSize={16}
            tone="control"
            disabled={form.atLimit}
            onPress={() => act({ action: "more" })}
          />
        </View>
        {figures.each !== undefined && figures.back !== undefined && (
          <Text variant="fine" tone="secondary">
            {fillNodes(copy.eachPays, {
              each: figure(figures.each),
              back: figure(figures.back, true),
            })}
          </Text>
        )}
      </View>
      <View style={styles.section}>
        <FieldLabel>{copy.whoPays}</FieldLabel>
        <View style={styles.rows}>
          {form.places.map((place, i) =>
            "open" in place.payer ? null : (
              <PayerRow
                key={placeKeys[i] ?? i}
                form={form}
                place={place}
                index={i}
                onRemove={() => onRemove(i)}
                act={act}
              />
            ),
          )}
          <SplitAddPayerRow form={form} engine={engine} account={account} act={act} />
        </View>
      </View>
      <Text variant="caption" tone="secondary">
        {copy.footnote}
      </Text>
    </>
  )
}

/** Custom amounts: the requester's own part, each payer's, and what is left to assign. */
export function CustomSplit({ form, engine, account, placeKeys, onRemove, act }: PlacesListProps) {
  const { color } = usePalette()
  const { figures } = form
  const me = form.myName || form.ownTag || copy.you
  return (
    <View style={styles.section}>
      <View style={styles.summary}>
        <FieldLabel grow>{copy.whoPaysCustom}</FieldLabel>
        <TextButton label={copy.splitEvenly} tone="link" onPress={() => act({ action: "even" })} />
      </View>
      <View style={styles.rows}>
        <View style={[styles.customRow, { backgroundColor: color.tile }]}>
          <Avatar name={me} size={size.pickMark} />
          <View style={styles.grow}>
            <NameInput
              value={form.myName}
              placeholder={copy.you}
              label={copy.yourName}
              maxBytes={form.nameMax}
              onChange={(name) => act({ action: "myName", name })}
            />
            <Text variant="caption" tone="secondary" numberOfLines={1}>
              {copy.yourShare}
            </Text>
          </View>
          <AmountInput
            value={form.mine}
            label={copy.yourShare}
            onChange={(value) => act({ action: "mine", value })}
          />
          {/* Where a payer's Remove sits, so every amount lines up. */}
          <View style={styles.remove} />
        </View>
        <FillIn form={form} at="mine" act={act} />
        {form.places.map((place, i) => (
          <PayerRow
            key={placeKeys[i] ?? i}
            form={form}
            place={place}
            index={i}
            onRemove={() => onRemove(i)}
            act={act}
          />
        ))}
        <SplitAddPayerRow form={form} engine={engine} account={account} act={act} />
      </View>
      {figures.total !== undefined && figures.left !== undefined && (
        <Text variant="fine" tone={figures.over ? "bad" : "secondary"}>
          {figures.over
            ? fill(copy.overAssigned, { over: figures.left })
            : figures.ready
            ? fillNodes(copy.addsUp, {
                total: figure(figures.total),
                back: figure(figures.back ?? "", true),
              })
            : fillNodes(copy.leftToAssign, { left: figure(figures.left), total: figures.total })}
        </Text>
      )}
    </View>
  )
}

/** A payer on the list: their name or @tag, their amount with custom amounts, and Remove. */
function PayerRow({
  form,
  place,
  index,
  onRemove,
  act,
}: {
  form: EngineSplitForm
  place: SplitFormPlace
  index: number
  onRemove(): void
  act: Act
}) {
  const { color } = usePalette()
  const { payer, title } = place
  const line =
    "tag" in payer
      ? fill(copy.tag, { tag: payer.tag })
      : "name" in payer
      ? copy.nameOnly
      : copy.openPlaceNote
  const leading =
    "open" in payer ? (
      <Disc icon="link" tone="control" size={size.pickMark} />
    ) : (
      <Avatar name={title} size={size.pickMark} />
    )
  const body = (
    <>
      <View style={styles.grow}>
        {"tag" in payer || !form.custom ? (
          <Text variant="label" numberOfLines={1}>
            {title}
          </Text>
        ) : (
          <NameInput
            value={"name" in payer ? payer.name : ""}
            placeholder={copy.openPlace}
            label={fill(copy.nameFor, { name: title })}
            maxBytes={form.nameMax}
            onChange={(name) => act({ action: "rename", place: index, name })}
          />
        )}
        <Text variant="caption" tone="secondary" numberOfLines={1}>
          {line}
        </Text>
      </View>
      {form.custom && (
        <AmountInput
          value={place.amount}
          label={fill(copy.amountFor, { name: title })}
          onChange={(value) => act({ action: "amount", place: index, value })}
        />
      )}
      <RoundButton
        icon="close"
        label={fill(copy.remove, { name: title })}
        size={size.sheetButton}
        iconSize={16}
        onPress={onRemove}
      />
    </>
  )
  return (
    <>
      {form.custom ? (
        <View style={[styles.customRow, { backgroundColor: color.tile }]}>
          {leading}
          {body}
        </View>
      ) : (
        <ListRow leading={leading}>{body}</ListRow>
      )}
      <FillIn form={form} at={index} act={act} />
    </>
  )
}

const styles = StyleSheet.create({
  section: { gap: space[8] },
  rows: { gap: space[8] },
  grow: { flex: 1, minWidth: 0 },
  stepper: {
    minHeight: size.field,
    flexDirection: "row",
    alignItems: "center",
    gap: space[8],
    paddingHorizontal: space[12],
    borderRadius: radius[12],
  },
  customRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[8],
    paddingVertical: space[12],
    paddingHorizontal: space[12],
    borderRadius: radius[12],
  },
  summary: { flexDirection: "row", alignItems: "center", gap: space[12] },
  remove: { width: size.sheetButton },
})

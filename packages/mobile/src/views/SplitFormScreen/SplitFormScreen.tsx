import type {
  EngineSplitForm,
  SplitFormAction,
  SplitFormPlace,
} from "@obsidion/mobile-engine/protocol"
import { Fragment, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react"
import { StyleSheet, TextInput, View } from "react-native"
import {
  Avatar,
  BrandTile,
  Button,
  Disc,
  Field,
  GradientSpinner,
  GroupLabel,
  ListRow,
  RoundButton,
  ScreenHeader,
  Text,
  TextButton,
  opacity,
  radius,
  size,
  space,
  type as typeStyles,
  usePalette,
  Announced,
} from "@obsidion/mobile-ds"
import errors from "@obsidion/wallet-features/errorCatalog.copy"
import tagCopy from "@obsidion/wallet-features/contacts/TagSearchBar.copy"
import waysCopy from "@obsidion/wallet-features/payDetails/PayWaysEditor/PayWaysEditor.copy"
import copy from "@obsidion/wallet-features/splits/SplitFormScreen/SplitFormScreen.copy"
import { useEchoed } from "../../hooks/useEchoed"
import { filterContacts, rowWords } from "../../logic/contacts/contacts"
import type { EngineClient, WalletAccount } from "../../logic/engineClient/engineClient"
import { fill } from "../../logic/fill/fill"
import { addHint, cutToBytes, splitFailureWords } from "../../logic/splits/splits"
import { copy as failureCopy } from "../FailureMessage/FailureMessage.copy"
import { useTagLookup } from "../TagSearch/TagSearch"
import { copy as own } from "./SplitFormScreen.copy"

/** How many of the contacts a typed name matches the form offers, as the web's. */
const SUGGESTIONS = 4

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

/** Purely reconciles stable row keys with `count`, splicing out indices queued by Remove in custom mode. */
function syncPlaceKeys(
  state: {
    ids: readonly number[]
    next: number
    pendingRemoves: readonly { index: number }[]
  },
  count: number,
  custom: boolean,
) {
  if (!custom) {
    if (count === state.ids.length && state.pendingRemoves.length === 0) return state
    const ids = [...state.ids]
    let next = state.next
    while (ids.length < count) ids.push(next++)
    if (ids.length > count) ids.length = count
    return { ids, next, pendingRemoves: [] }
  }
  if (count === state.ids.length) return state
  const ids = [...state.ids]
  let next = state.next
  if (count > ids.length) {
    while (ids.length < count) ids.push(next++)
    return { ids, next, pendingRemoves: [] }
  }
  const pendingRemoves = [...state.pendingRemoves]
  while (ids.length > count) {
    const removed = pendingRemoves.shift()?.index
    const at = removed !== undefined && removed < ids.length ? removed : ids.length - 1
    ids.splice(at, 1)
  }
  return { ids, next, pendingRemoves }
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
  const [placeKeys, setPlaceKeys] = useState<{
    ids: readonly number[]
    next: number
    pendingRemoves: readonly { index: number }[]
  }>({ ids: [], next: 0, pendingRemoves: [] })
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
      <Ways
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
        <Custom
          form={form}
          engine={engine}
          account={account}
          placeKeys={syncedKeys.ids}
          onRemove={removePlace}
          act={act}
        />
      ) : (
        <Even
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

/** Sends one of the form's actions; settles with the engine's reply and never rejects. */
type Act = (action: SplitFormAction) => Promise<unknown>

/** `text` with each `{key}` replaced by its node, as the web's `fmtNodes`. */
const fillNodes = (text: string, nodes: Readonly<Record<string, ReactNode>>) =>
  text
    .split(/\{(\w+)\}/)
    .map((part, i) => (i % 2 ? <Fragment key={i}>{nodes[part]}</Fragment> : part))

/** A figure in a line under the list, bold, and green for what the requester gets back. */
const figure = (amount: string, back?: boolean) => (
  <Text variant="captionBold" {...(back && { tone: "good" as const })}>
    {amount}
  </Text>
)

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

interface ListProps {
  form: EngineSplitForm
  engine: EngineClient
  account: WalletAccount
  act: Act
}

interface PlacesListProps extends ListProps {
  placeKeys: readonly number[]
  onRemove(index: number): void
}

/** An even split: how many people, what each pays, and who they are. */
function Even({ form, engine, account, placeKeys, onRemove, act }: PlacesListProps) {
  const { color } = usePalette()
  const { figures } = form
  const last = form.places[form.places.length - 1]
  const canFewer = form.places.length > 1 && !!last && "open" in last.payer
  return (
    <>
      <View style={styles.section}>
        {/* First, where Custom has Split evenly, so a second tap at the same spot undoes it. */}
        <View style={styles.summary}>
          <Label grow>{copy.people}</Label>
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
        <Label>{copy.whoPays}</Label>
        <View style={styles.rows}>
          {form.places.map((place, i) =>
            "open" in place.payer ? null : (
              <Payer
                key={placeKeys[i] ?? i}
                form={form}
                place={place}
                index={i}
                onRemove={() => onRemove(i)}
                act={act}
              />
            ),
          )}
          <AddRow form={form} engine={engine} account={account} act={act} />
        </View>
      </View>
      <Text variant="caption" tone="secondary">
        {copy.footnote}
      </Text>
    </>
  )
}

/** Custom amounts: the requester's own part, each payer's, and what is left to assign. */
function Custom({ form, engine, account, placeKeys, onRemove, act }: PlacesListProps) {
  const { color } = usePalette()
  const { figures } = form
  const me = form.myName || form.ownTag || copy.you
  return (
    <View style={styles.section}>
      <View style={styles.summary}>
        <Label grow>{copy.whoPaysCustom}</Label>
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
          <Amount
            value={form.mine}
            label={copy.yourShare}
            onChange={(value) => act({ action: "mine", value })}
          />
          {/* Where a payer's Remove sits, so every amount lines up. */}
          <View style={styles.remove} />
        </View>
        <FillIn form={form} at="mine" act={act} />
        {form.places.map((place, i) => (
          <Payer
            key={placeKeys[i] ?? i}
            form={form}
            place={place}
            index={i}
            onRemove={() => onRemove(i)}
            act={act}
          />
        ))}
        <AddRow form={form} engine={engine} account={account} act={act} />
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

/** Fill in: the one empty amount takes what is left of the bill. */
function FillIn({ form, at, act }: { form: EngineSplitForm; at: number | "mine"; act: Act }) {
  const { figures } = form
  if (!form.custom || figures.fill !== at || figures.left === undefined) return null
  return (
    <View style={styles.fill}>
      <TextButton
        label={fill(copy.fillIn, { amount: figures.left })}
        tone="brand"
        onPress={() => act({ action: "fill", place: at })}
      />
    </View>
  )
}

/** A payer on the list: their name or @tag, their amount with custom amounts, and Remove. */
function Payer({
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
        <Amount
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

/** Add a name or @tag: the contacts it matches, and whom the registry finds for it. */
function AddRow({ form, engine, account, act }: ListProps) {
  const { color } = usePalette()
  const [typed, setTyped] = useState("")
  const contacts = account.contacts?.all ?? []
  const full = form.full
  const query = full ? "" : typed
  const lookup = useTagLookup(engine, contacts, query, form.ownTag)
  const listed = (tag: string) =>
    form.places.some(({ payer }) => "tag" in payer && payer.tag === tag)
  const suggestions = query.trim()
    ? filterContacts(contacts, query)
        .filter((c) => !listed(c.tag))
        .slice(0, SUGGESTIONS)
    : []
  const shownTags = new Set(suggestions.map((c) => c.tag))
  const hint = query.trim()
    ? addHint(query, lookup, (tag) => listed(tag) || shownTags.has(tag), suggestions.length)
    : undefined
  const checking = form.checking !== undefined
  const adding = useRef(false)
  const add = async (entry: string) => {
    // A second tap before the first is answered would refuse the name it just added.
    if (adding.current) return
    adding.current = true
    const was = typed
    const reply = await engine.request("splitFormAction", { action: "add", typed: entry })
    adding.current = false
    if (reply.ok && reply.value) setTyped((now) => (now === was ? "" : now))
  }
  const suggestion = (tag: string, title: string) => (
    <ListRow
      key={tag}
      leading={<Avatar name={title} size={size.pickMark} />}
      {...(!checking && { onPress: () => void add(`@${tag}`) })}
    >
      <View style={styles.grow}>
        <Text variant="label" numberOfLines={1}>
          {title}
        </Text>
        <Text variant="caption" tone="secondary" numberOfLines={1}>
          {fill(copy.tag, { tag })}
        </Text>
      </View>
      <TextButton
        label={copy.add}
        accessibilityLabel={`${copy.add} ${title}`}
        disabled={checking}
        onPress={() => void add(`@${tag}`)}
      />
    </ListRow>
  )
  return (
    <>
      <View style={full ? styles.off : undefined}>
        <ListRow dashed leading={<Disc icon="plus" tone="control" size={size.pickMark} />}>
          <TextInput
            value={full ? "" : typed}
            editable={!full}
            onChangeText={(text) => {
              setTyped(text)
              // Typing clears a refusal.
              if (form.refusal) act({ action: "typing" })
            }}
            onSubmitEditing={() => void add(typed)}
            placeholder={copy.addPlaceholder}
            accessibilityLabel={copy.addPlaceholder}
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="done"
            placeholderTextColor={color.textSecondary}
            selectionColor={color.fieldFocus}
            style={[styles.input, { color: color.textPrimary }]}
          />
          {typed.trim() && !full ? (
            <TextButton label={copy.add} disabled={checking} onPress={() => void add(typed)} />
          ) : null}
        </ListRow>
      </View>
      {suggestions.length > 0 && <GroupLabel>{copy.yourContacts}</GroupLabel>}
      {suggestions.map((c) => suggestion(c.tag, rowWords(c).title))}
      {hint?.kind === "found" && suggestion(hint.tag, `@${hint.tag}`)}
      {hint?.kind === "looking" && (
        <ListRow leading={<GradientSpinner size={size.pickMark} />} title={tagCopy.lookingUp} />
      )}
      {hint?.kind === "notFound" && (
        <ListRow
          leading={<Disc icon="user-unfollow" tone="control" size={size.pickMark} />}
          title={tagCopy.notFound}
          subtitle={tagCopy.notFoundHint}
          announce
        />
      )}
      {full ? (
        <Text variant="caption" tone="secondary">
          {fill(copy.full, { count: String(form.places.length + 1) })}
        </Text>
      ) : (
        form.refusal && (
          <Announced variant="caption" tone="bad">
            {copy.refusals[form.refusal]}
          </Announced>
        )
      )}
    </>
  )
}

/** How can they pay: zk.money and any wallet always, then the saved ways, each on or off. */
function Ways({
  form,
  engine,
  failed,
  onBack,
  onWay,
  onShow,
  onCreate,
}: {
  form: EngineSplitForm
  engine: EngineClient
  failed: ReactNode
  onBack(): void
  onWay(id?: number): void
  onShow(id: number, on: boolean): void
  onCreate(): void
}) {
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

/** A custom amount: a small box with its dollar sign. */
function Amount({
  value,
  label,
  onChange,
}: {
  value: string
  label: string
  onChange(value: string): Promise<unknown>
}) {
  const { color } = usePalette()
  const [typed, setTyped] = useEchoed(value, onChange)
  return (
    <View style={[styles.amount, { backgroundColor: color.canvas }]}>
      <Text variant="bodyMed" tone="secondary">
        $
      </Text>
      <TextInput
        value={typed}
        onChangeText={setTyped}
        placeholder="0.00"
        accessibilityLabel={label}
        keyboardType="decimal-pad"
        placeholderTextColor={color.textSecondary}
        selectionColor={color.fieldFocus}
        style={[styles.input, { color: color.textPrimary }]}
      />
    </View>
  )
}

/**
 * A name typed in place on its row, which the form takes at each key. The form trims what it takes,
 * so the trimmed text is what is sent and echoed back.
 */
function NameInput({
  value,
  placeholder,
  label,
  maxBytes,
  onChange,
}: {
  value: string
  placeholder: string
  label: string
  /** The longest name a split carries: the field cuts a longer one. */
  maxBytes: number
  onChange(value: string): Promise<unknown>
}) {
  const { color } = usePalette()
  const [typed, setTyped] = useEchoed(value, onChange, (text) => text.trim())
  return (
    <TextInput
      value={typed}
      onChangeText={(text) => setTyped(cutToBytes(text, maxBytes))}
      placeholder={placeholder}
      accessibilityLabel={label}
      autoCapitalize="words"
      autoCorrect={false}
      spellCheck={false}
      returnKeyType="done"
      placeholderTextColor={color.textSecondary}
      selectionColor={color.fieldFocus}
      style={[styles.name, { color: color.textPrimary }]}
    />
  )
}

function Label({ children, grow }: { children: string; grow?: boolean }) {
  return (
    <Text variant="field" tone="secondary" style={grow && styles.grow}>
      {children}
    </Text>
  )
}

const styles = StyleSheet.create({
  wait: { alignItems: "center", paddingVertical: space[40] },
  waysBody: { gap: space[24] },
  section: { gap: space[8] },
  rows: { gap: space[8] },
  off: { opacity: opacity.off },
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
  fill: { alignItems: "flex-end" },
  amount: {
    width: size.splitAmountBox,
    minHeight: size.inlineInput,
    flexDirection: "row",
    alignItems: "center",
    gap: space[4],
    paddingHorizontal: space[8],
    borderRadius: radius[8],
  },
  remove: { width: size.sheetButton },
  input: {
    flex: 1,
    paddingVertical: space[4],
    fontFamily: typeStyles.input.fontFamily,
    fontSize: typeStyles.input.fontSize,
  },
  name: {
    fontFamily: typeStyles.label.fontFamily,
    fontSize: typeStyles.label.fontSize,
    paddingVertical: space[4],
    paddingHorizontal: 0,
  },
  // The buttons sit at the foot of the page, as Request link's do.
  foot: { flexGrow: 1, justifyContent: "flex-end", gap: space[12] },
})

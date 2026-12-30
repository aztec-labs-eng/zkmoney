import type { EngineSplitForm } from "@obsidion/mobile-engine/protocol"
import { useRef, useState } from "react"
import { StyleSheet, TextInput, View } from "react-native"
import {
  Announced,
  Avatar,
  Disc,
  GradientSpinner,
  GroupLabel,
  ListRow,
  Text,
  TextButton,
  opacity,
  size,
  space,
  type as typeStyles,
  usePalette,
} from "@obsidion/mobile-ds"
import tagCopy from "@obsidion/wallet-features/contacts/TagSearchBar.copy"
import copy from "@obsidion/wallet-features/splits/SplitFormScreen/SplitFormScreen.copy"
import { filterContacts, rowWords } from "../../logic/contacts/contacts"
import type { EngineClient, WalletAccount } from "../../logic/engineClient/engineClient"
import { fill } from "../../logic/fill/fill"
import { addHint } from "../../logic/splits/splits"
import { useTagLookup } from "../TagSearch/TagSearch"
import type { Act } from "./SplitFormFields"

/** How many of the contacts a typed name matches the form offers, as the web's. */
const SUGGESTIONS = 4

interface Props {
  form: EngineSplitForm
  engine: EngineClient
  account: WalletAccount
  act: Act
}

/** Add a name or @tag: the contacts it matches, and whom the registry finds for it. */
export function SplitAddPayerRow({ form, engine, account, act }: Props) {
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

const styles = StyleSheet.create({
  off: { opacity: opacity.off },
  grow: { flex: 1, minWidth: 0 },
  input: {
    flex: 1,
    paddingVertical: space[4],
    fontFamily: typeStyles.input.fontFamily,
    fontSize: typeStyles.input.fontSize,
  },
})

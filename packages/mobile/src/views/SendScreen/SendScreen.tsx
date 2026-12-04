import type { EngineContact } from "@obsidion/mobile-engine/protocol"
import { useState } from "react"
import { Keyboard, Pressable, StyleSheet, View } from "react-native"
import {
  Announced,
  Avatar,
  Button,
  Card,
  Disc,
  ListRow,
  MoreButton,
  opacity,
  ScreenHeader,
  SearchField,
  size,
  space,
  StatusBadge,
  Text,
} from "@obsidion/mobile-ds"
import { filterContacts, recentOf, rowWords, typedTag } from "../../logic/contacts/contacts"
import type { EngineClient, WalletAccount } from "../../logic/engineClient/engineClient"
import { fill } from "../../logic/fill/fill"
import { LookupRow, useTagLookup } from "../TagSearch/TagSearch"
import { copy } from "./SendScreen.copy"

/** How many people Send offers, as the web's. */
const RECENT = 4

/**
 * The Send page: a paylink or an address for someone not on zk.money, or a zk.money user, picked
 * from the recent ones or found by their @tag. A tap on whoever the search shows pays them, as Send
 * does.
 */
export function SendScreen({
  engine,
  account,
  onBack,
  onPaylink,
  onAddress,
  onPick,
  onAll,
  initialQuery = "",
}: {
  engine: EngineClient
  account: WalletAccount
  onBack(): void
  onPaylink(): void
  /** Opens Send to an address. */
  onAddress(): void
  /** Pays someone by their tag. */
  onPick(tag: string): void
  onAll(): void
  /** What the search holds as the page opens, such as a tag the scanner read. */
  initialQuery?: string
}) {
  const [query, setQuery] = useState(initialQuery)
  const [focused, setFocused] = useState(false)
  const { contacts } = account
  const all = contacts?.all ?? []
  const lookup = useTagLookup(engine, all, query, account.tag)
  const typed = typedTag(query)
  const recent = recentOf(contacts, RECENT)
  // The list and View all show once the page has read the book, so neither moves under a finger.
  const ready = !!contacts?.complete
  // Whom Send pays: the contact the tag names, or whoever the registry found for it.
  const named = all.some((c) => c.tag === typed)
    ? typed
    : lookup.kind === "add-offer"
    ? lookup.tag
    : undefined
  const others = filterContacts(all, query).filter((c) => c.tag !== named)
  /** The found person's card words: the name the user gave them, else their @tag. */
  const found = named && rowWords(all.find((c) => c.tag === named) ?? { tag: named, name: named })
  const pick = (tag: string) => {
    Keyboard.dismiss()
    onPick(tag)
  }
  return (
    <>
      <ScreenHeader title={copy.title} backLabel={copy.back} onBack={onBack} />
      {!typed && (
        <View style={styles.section}>
          <Text variant="section" accessibilityRole="header">
            {copy.notOn}
          </Text>
          <ListRow
            leading={<Disc icon="link" size={size.optionMark} shape="tile" />}
            title={copy.paylink}
            subtitle={copy.paylinkLine}
            accessibilityLabel={copy.paylink}
            accessibilityHint={copy.paylinkLine}
            onPress={onPaylink}
          />
          <ListRow
            leading={<Disc icon="wallet" size={size.optionMark} shape="tile" />}
            title={copy.address}
            subtitle={copy.addressLine}
            accessibilityLabel={copy.address}
            accessibilityHint={copy.addressLine}
            onPress={onAddress}
          />
        </View>
      )}
      {/* One field in one place, so typing the first letter keeps it and the keyboard. */}
      <View style={typed ? styles.found : styles.section}>
        {!typed && (
          <View style={styles.head}>
            <Text variant="section" accessibilityRole="header">
              {copy.users}
            </Text>
            {ready && <MoreButton label={copy.viewAll} onPress={onAll} />}
          </View>
        )}
        <SearchField
          value={query}
          onChangeText={setQuery}
          focused={focused}
          onFocusChange={setFocused}
          label={copy.search}
          placeholder={copy.search}
          clear={{ label: copy.clear, onPress: () => setQuery("") }}
          alone
        />
        {typed ? (
          <>
            {named && found && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={[
                  found.title,
                  fill(copy.domain, { tag: named }),
                  copy.private,
                ].join(", ")}
                onPress={() => pick(named)}
                style={({ pressed }) => pressed && styles.pressed}
              >
                <Card padding={space[20]} style={styles.card}>
                  <Avatar name={found.initial} size={size.foundAvatar} />
                  <View style={styles.who}>
                    <Announced variant="label" numberOfLines={1}>
                      {found.title}
                    </Announced>
                    <Text variant="caption" tone="secondary" numberOfLines={1}>
                      {fill(copy.domain, { tag: named })}
                    </Text>
                  </View>
                  <StatusBadge label={copy.private} tone="paid" icon="shield-check" />
                </Card>
              </Pressable>
            )}
            {others.map((contact) => (
              <PersonRow key={contact.tag} contact={contact} onPress={() => pick(contact.tag)} />
            ))}
            {lookup.kind !== "add-offer" && (
              <LookupRow lookup={lookup} reports={engine.reports} onOpen={() => {}} />
            )}
          </>
        ) : (
          <View style={styles.people}>
            {recent.length > 0 ? (
              recent.map((contact) => (
                <PersonRow key={contact.tag} contact={contact} onPress={() => pick(contact.tag)} />
              ))
            ) : (
              <View style={styles.empty}>
                {ready && (
                  <Text tone="secondary" align="center">
                    {copy.empty}
                  </Text>
                )}
              </View>
            )}
          </View>
        )}
      </View>
      {named && (
        <>
          <View style={styles.rest} />
          <Button title={copy.send} onPress={() => pick(named)} />
        </>
      )}
    </>
  )
}

/** One of the people Send offers: their given name, else their @tag. */
function PersonRow({ contact, onPress }: { contact: EngineContact; onPress(): void }) {
  const { title, initial } = rowWords(contact)
  return (
    <ListRow size="large" leading={<Avatar name={initial} />} title={title} onPress={onPress} />
  )
}

const styles = StyleSheet.create({
  section: { gap: space[12] },
  head: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  people: { gap: space[4] },
  found: { gap: space[24] },
  /** The badge drops under the row when the name would not fit beside it. */
  card: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space[16] },
  who: { flexGrow: 1, flexShrink: 1, gap: space[2] },
  pressed: { opacity: opacity.pressed },
  empty: { minHeight: size.emptyList, justifyContent: "center" },
  rest: { flex: 1 },
})

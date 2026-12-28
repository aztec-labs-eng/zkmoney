import type { ReactNode } from "react"
import { StyleSheet, View } from "react-native"
import { Disc, NoteLine, Sheet, SheetHead, size, space } from "@obsidion/mobile-ds"
import type { EngineClient } from "../../logic/engineClient/engineClient"
import type { LogInChoice } from "../../logic/passkeyChoice/passkeyChoice"
import { fill } from "../../logic/fill/fill"
import type { ShownLink } from "../../logic/links/links"
import { copy } from "./LinkSheetFrame.copy"

/** What a link's sheet takes, whichever kind of link it shows. */
export interface LinkSheetProps {
  engine: EngineClient
  /** The link the sheet shows, by the page's id. */
  link: ShownLink
  /** The @tag of the account the phone remembers, which Log in opens. */
  remembered?: string
  /** A sign-in runs. */
  signingIn: boolean
  /** The remembered account's keys, once Log in found several, for the person to pick one. */
  choices: readonly LogInChoice[] | undefined
  onLogIn(): void
  /** Asks the phone for that passkey alone, or for the account's phone key with `phoneKey`. */
  onChoose(credentialId: string, phoneKey?: true): void
  onClose(): void
}

interface Props {
  /** The amount, or the sheet's own title until the page has read one. */
  title: string
  /** Who the money comes from or goes to. */
  subtitle: string | undefined
  /** The sender's or the requester's note. */
  note: string | undefined
  /** Back to the sheet's last step, such as a split's names from its open places. */
  onBack?(): void
  onClose(): void
  /** The sheet's step: its words and its actions. */
  children: ReactNode
}

/** A paylink's or a request link's sheet: the amount, who, the link's mark and the note, over its step. */
export function LinkSheetFrame({ title, subtitle, note, onBack, onClose, children }: Props) {
  return (
    <Sheet onClose={onClose}>
      <SheetHead
        title={title}
        subtitle={subtitle}
        mark={<Disc icon="link" size={size.optionMark} />}
        {...(onBack && { onBack })}
      />
      {note && <NoteLine icon="chat-bubble" label={fill(copy.note, { note })} spoken={note} tile />}
      <View style={styles.body}>{children}</View>
    </Sheet>
  )
}

const styles = StyleSheet.create({
  body: { gap: space[16] },
})

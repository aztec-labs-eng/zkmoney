import type { ReactNode } from "react"
import { StyleSheet, View } from "react-native"
import { Disc, NoteLine, Sheet, SheetHead, size, space } from "@obsidion/mobile-ds"
import type { EngineClient } from "../../logic/engineClient/engineClient"
import { fill } from "../../logic/fill/fill"
import type { ShownLink } from "../../logic/links/links"
import type { LinkSplit } from "@obsidion/mobile-engine/protocol"
import type { LinkReview, LinkSignUpOffer } from "../../logic/signUp/signUp"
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
  onLogIn(): void
  /**
   * Creates an account from the paylink, which pays for its @tag as `offer` says, with the `split`
   * its claim sheet priced, and the `chosenSplit` for a @tag the person picks.
   */
  onSignUp?(offer: LinkSignUpOffer, split?: LinkSplit, chosenSplit?: LinkSplit): void
  /** Step three of the sign-up this paylink paid for. */
  review?: LinkReview
  /** Step three's claim ran on its own, so a sheet shown again never starts another. */
  onAutoClaimed?(): void
  onClose(): void
}

interface Props {
  /** The amount, or the sheet's own title until the page has read one. */
  title: string
  /** Who the money comes from or goes to. */
  subtitle: string | undefined
  /** The sender's or the requester's note. */
  note: string | undefined
  onClose(): void
  /** The sheet's step: its words and its actions. */
  children: ReactNode
}

/**
 * A paylink's or a request link's sheet: the amount, who, the link's mark and the note, over its
 * step. Only its close button closes it: a stray tap beside it while the link loads keeps it.
 */
export function LinkSheetFrame({ title, subtitle, note, onClose, children }: Props) {
  return (
    <Sheet>
      <SheetHead
        title={title}
        subtitle={subtitle}
        mark={<Disc icon="link" size={size.optionMark} />}
        onClose={onClose}
      />
      {note && <NoteLine icon="chat-bubble" label={fill(copy.note, { note })} spoken={note} tile />}
      <View style={styles.body}>{children}</View>
    </Sheet>
  )
}

const styles = StyleSheet.create({
  body: { gap: space[16] },
})

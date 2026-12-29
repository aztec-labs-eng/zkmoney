import type { ReactNode } from "react"
import { StyleSheet, View } from "react-native"
import { Disc, NoteLine, Sheet, SheetHead, size, space } from "@obsidion/mobile-ds"
import type { EngineClient } from "../../logic/engineClient/engineClient"
import type { LogInChoice } from "../../logic/passkeyChoice/passkeyChoice"
import { fill } from "../../logic/fill/fill"
import type { ShownLink } from "../../logic/links/links"
import type { EngineFailure, LinkSplit } from "@obsidion/mobile-engine/protocol"
import type { LinkReview, LinkSignUpOffer } from "../../logic/signUp/signUp"
import { copy } from "./LinkSheetFrame.copy"

/** What a link's sheet takes, whichever kind of link it shows. */
export interface LinkSheetProps {
  engine: EngineClient
  /** The link the sheet shows, by the page's id. */
  link: ShownLink
  /** The @tag of the account the phone remembers, which Log in opens. */
  remembered?: string
  /** The passkey that last logged in to it, by its id. */
  rememberedKey?: string
  /** A sign-in runs. */
  signingIn: boolean
  /** The last log-in failed. */
  logInFailure?: EngineFailure
  /** The remembered account's keys, once Log in found several, for the person to pick one. */
  choices: readonly LogInChoice[] | undefined
  onLogIn(): void
  /**
   * Creates an account from the paylink, which pays for its @tag as `offer` says, with the `split`
   * its claim sheet priced, and the `chosenSplit` for a @tag the person picks.
   */
  onSignUp?(offer: LinkSignUpOffer, split?: LinkSplit, chosenSplit?: LinkSplit): void
  /** Step three of the sign-up this paylink paid for. */
  review?: LinkReview
  /** Asks the phone for that passkey alone, or for the account's phone key with `phoneKey`. */
  onChoose(credentialId: string, phoneKey?: true): void
  onClose(): void
}

interface ContentProps {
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
 * What a link's sheet shows inside its `Sheet`: the amount, who, the link's mark and the note, over
 * its step. Only its close button closes it: a stray tap beside it while the link loads keeps it. The
 * claim sheet swaps it for the claim's outcome inside the same `Sheet`.
 */
export function LinkSheetContent({ title, subtitle, note, onClose, children }: ContentProps) {
  return (
    <>
      <SheetHead
        title={title}
        subtitle={subtitle}
        mark={<Disc icon="link" size={size.optionMark} />}
        onClose={onClose}
      />
      {note && <NoteLine icon="chat-bubble" label={fill(copy.note, { note })} spoken={note} tile />}
      <View style={styles.body}>{children}</View>
    </>
  )
}

/** A request link's sheet: the amount, who, the link's mark and the note, over its step. */
export function LinkSheetFrame(content: ContentProps) {
  return (
    <Sheet>
      <LinkSheetContent {...content} />
    </Sheet>
  )
}

const styles = StyleSheet.create({
  body: { gap: space[16] },
})

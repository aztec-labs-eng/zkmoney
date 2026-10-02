import { LEFTOVER_PASSKEY_COPY } from "@obsidion/passkey-web"
import { PASSKEYS_DOCS_URL } from "../links"

/** The line under a card for a prompt that left a passkey behind: where it is and how to delete it. */
export function LeftoverPasskeyLine() {
  return (
    <p className="lcw-leftover" data-testid="passkey-leftover">
      {LEFTOVER_PASSKEY_COPY.line}{" "}
      <a
        href={`${PASSKEYS_DOCS_URL}#${LEFTOVER_PASSKEY_COPY.anchor}`}
        target="_blank"
        rel="noreferrer"
      >
        {LEFTOVER_PASSKEY_COPY.link}
      </a>
      .
    </p>
  )
}

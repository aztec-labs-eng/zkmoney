const BIDI_CONTROLS = /\p{Bidi_Control}/gu
const MARK_RUN = /(\p{M}{3})\p{M}+/gu

export function plainText(text: string): string {
  return text.normalize("NFC").replace(BIDI_CONTROLS, "").replace(MARK_RUN, "$1")
}

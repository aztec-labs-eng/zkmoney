/** `text` with each `{key}` replaced by its value. */
export const fill = (text: string, values: Record<string, string>) =>
  text.replace(/\{(\w+)\}/g, (_, key: string) => values[key] ?? "")

/**
 * Words VoiceOver reads as one label, as sentences: a period closes each part that ends without its
 * own, so none runs into the next and none ends in two.
 */
export const sentences = (...parts: (string | false | undefined)[]) =>
  parts
    .filter((part): part is string => !!part)
    .map((part) => (/[.…!?]$/.test(part) ? part : `${part}.`))
    .join(" ")

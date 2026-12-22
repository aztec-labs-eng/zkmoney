
type QrToString = (
  text: string,
  opts: { type: "terminal"; small?: boolean },
) => Promise<string>

export async function renderQrToTerminal(text: string): Promise<string | null> {
  try {
    const mod = (await import("qrcode")) as unknown as {
      toString?: QrToString
      default?: { toString?: QrToString }
    }
    const toString = mod.toString ?? mod.default?.toString
    if (!toString) return null
    return await toString(text, { type: "terminal", small: true })
  } catch {
    return null
  }
}

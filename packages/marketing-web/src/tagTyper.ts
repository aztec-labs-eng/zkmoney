const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Loops the tag card: type the tag, confirm it is available, hold, clear. The markup holds the finished state. */
export function mountTagTyper(card: HTMLElement) {
  const text = card.querySelector<HTMLElement>("[data-tag-text]")
  if (!text) return
  const tag = text.textContent ?? ""

  const loop = async () => {
    for (;;) {
      text.textContent = ""
      card.classList.remove("is-checked")
      await wait(700)
      for (const ch of tag) {
        text.textContent += ch
        await wait(80 + Math.random() * 40)
      }
      await wait(400)
      card.classList.add("is-checked")
      await wait(2500)
      card.classList.remove("is-checked")
      await wait(300)
    }
  }

  card.classList.add("is-typing")
  void loop()
}

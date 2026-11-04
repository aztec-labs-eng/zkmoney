// The hero's wallet card: it flips between what you see and what everyone else sees, each field
// scrambling into ciphertext and back. A click on the switch picks a view and stops the flipping.

const HEX = "0123456789abcdef"
const HOLD_MS = 4200
const SCRAMBLE_MS = 700

const cipher = (length: number) => {
  let s = "0x"
  while (s.length < Math.max(length, 6)) s += HEX[Math.floor(Math.random() * 16)]
  return s.slice(0, Math.max(length, 6))
}

// Reveals `to` left to right while the unrevealed tail cycles through hex.
function scramble(el: HTMLElement, to: string) {
  const start = performance.now()
  const frame = (now: number) => {
    const p = Math.min(1, (now - start) / SCRAMBLE_MS)
    const shown = Math.floor(p * to.length)
    let tail = ""
    for (let i = shown; i < to.length; i++) tail += to[i] === " " ? " " : HEX[Math.floor(Math.random() * 16)]
    el.textContent = to.slice(0, shown) + tail
    if (p < 1) requestAnimationFrame(frame)
  }
  requestAnimationFrame(frame)
}

export function mountVault(root: HTMLElement, reduceMotion: boolean) {
  const buttons = Array.from(root.querySelectorAll<HTMLButtonElement>("[data-view]"))
  const fields = Array.from(root.querySelectorAll<HTMLElement>("[data-scramble]")).map((el) => ({
    el,
    mine: el.textContent ?? "",
  }))

  let hidden = false
  let auto = !reduceMotion
  let visible = true
  new IntersectionObserver(([entry]) => (visible = entry.isIntersecting)).observe(root)

  const show = (isPublic: boolean) => {
    if (isPublic === hidden) return
    hidden = isPublic
    root.classList.toggle("is-public", hidden)
    for (const b of buttons) b.setAttribute("aria-pressed", String((b.dataset.view === "public") === hidden))
    for (const f of fields) {
      const to = hidden ? cipher(f.mine.length) : f.mine
      if (reduceMotion) f.el.textContent = to
      else scramble(f.el, to)
    }
  }

  for (const b of buttons) {
    b.addEventListener("click", () => {
      auto = false
      show(b.dataset.view === "public")
    })
  }

  const flip = () => {
    if (!auto) return
    if (visible && !document.hidden) show(!hidden)
    setTimeout(flip, HOLD_MS)
  }
  if (auto) setTimeout(flip, HOLD_MS)
}

// The hero's wallet card: it flips between what you see and what everyone else sees, each field
// scrambling into ciphertext and back. A click on the switch picks a view and stops the flipping.

// Block glyphs read as sealed noise; hex would read as a public explorer's data.
const NOISE = "░▒▓█▚▞▙▟▛▜"
const HOLD_MS = 4200
const SCRAMBLE_MS = 700
const SHIMMER_MS = 140

const glyph = () => NOISE[Math.floor(Math.random() * NOISE.length)]

const cipher = (length: number) => {
  let s = ""
  for (let i = 0; i < length; i++) s += glyph()
  return s
}

// Reveals `to` left to right while the unrevealed tail cycles through noise.
function scramble(el: HTMLElement, to: string) {
  const start = performance.now()
  const frame = (now: number) => {
    const p = Math.min(1, (now - start) / SCRAMBLE_MS)
    const shown = Math.floor(p * to.length)
    el.textContent = to.slice(0, shown) + cipher(to.length - shown)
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

  // Keeps the ciphertext moving while the public view holds.
  let shimmer: ReturnType<typeof setInterval> | undefined
  const startShimmer = () => {
    if (reduceMotion || !hidden || shimmer) return
    shimmer = setInterval(() => {
      if (!visible || document.hidden) return
      for (const f of fields) {
        const s = Array.from(f.el.textContent ?? "")
        s[Math.floor(Math.random() * s.length)] = glyph()
        f.el.textContent = s.join("")
      }
    }, SHIMMER_MS)
  }

  const show = (isPublic: boolean) => {
    if (isPublic === hidden) return
    hidden = isPublic
    clearInterval(shimmer)
    shimmer = undefined
    root.classList.toggle("is-public", hidden)
    for (const b of buttons)
      b.setAttribute("aria-pressed", String((b.dataset.view === "public") === hidden))
    for (const f of fields) {
      const to = hidden ? cipher(f.mine.length) : f.mine
      if (reduceMotion) f.el.textContent = to
      else scramble(f.el, to)
    }
    setTimeout(startShimmer, SCRAMBLE_MS)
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

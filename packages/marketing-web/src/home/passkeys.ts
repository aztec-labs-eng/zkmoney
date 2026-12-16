/** The passkeys phone stage's progressive touch: the app icon and the dollar fly out of the phone
 * once when the stage scrolls into view, then float. Without the script, or with reduced motion,
 * both logos sit in place. */
export function mountPasskeys(root: HTMLElement, reduceMotion: boolean) {
  const stage = root.querySelector<HTMLElement>("[data-passkeys-stage]")
  const phone = root.querySelector<HTMLElement>("[data-passkeys-phone]")
  const logos = Array.from(root.querySelectorAll<HTMLElement>("[data-passkeys-logo]"))
  if (reduceMotion || !stage || !phone || logos.length !== 2) return
  if (!("IntersectionObserver" in window) || !("animate" in logos[0])) return

  stage.classList.add("passkeys__stage--live")
  logos.forEach((logo, i) => logo.style.setProperty("--float-delay", `${-i * 2.6}s`))

  const io = new IntersectionObserver(
    ([entry]) => {
      if (!entry.isIntersecting) return
      io.disconnect()
      const p = phone.getBoundingClientRect()
      logos.forEach((logo, i) => {
        const r = logo.getBoundingClientRect()
        const dx = p.left + p.width / 2 - (r.left + r.width / 2)
        const dy = p.top + p.height * 0.3 - (r.top + r.height / 2)
        logo
          .animate(
            [
              { opacity: 0, transform: `translate(${dx}px, ${dy}px) scale(0.25)` },
              { opacity: 1, offset: 0.25 },
              { opacity: 1, transform: "none" },
            ],
            {
              duration: 1100,
              delay: i * 180,
              easing: "cubic-bezier(.2,.8,.2,1)",
              fill: "backwards",
            },
          )
          .finished.then(() => logo.classList.add("is-out"))
          .catch(() => logo.classList.add("is-out"))
      })
    },
    { threshold: 0.35 },
  )
  io.observe(stage)
}

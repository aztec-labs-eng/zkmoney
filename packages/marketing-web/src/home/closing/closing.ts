/** The closing phone stage's progressive touch: the two dollars fly out of the phone once when the
 * stage scrolls into view, then keep the gentle float. Without the script, or with reduced motion,
 * both dollars sit in place. */
export function mountClosing(root: HTMLElement, reduceMotion: boolean) {
  const stage = root.querySelector<HTMLElement>("[data-closing-stage]")
  const phones = Array.from(root.querySelectorAll<HTMLElement>("[data-closing-phone]"))
  const logos = Array.from(root.querySelectorAll<HTMLElement>("[data-closing-logo]"))
  if (reduceMotion || !stage || phones.length === 0 || logos.length !== 2) return
  if (!("IntersectionObserver" in window) || !("animate" in logos[0])) return

  // The phone-lying render shows on desktop and the app-screen phone on mobile.
  const visiblePhone = () => phones.find((phone) => phone.getClientRects().length > 0) ?? phones[0]

  stage.classList.add("closing__stage--live")
  logos.forEach((logo, i) => logo.style.setProperty("--float-delay", `${-i * 2.6}s`))

  // The float holds still offscreen. The fly-out plays once, when a third of the stage shows.
  let flown = false
  const io = new IntersectionObserver(
    ([entry]) => {
      stage.classList.toggle("closing__stage--away", !entry.isIntersecting)
      if (flown || entry.intersectionRatio < 0.35) return
      flown = true
      const p = visiblePhone().getBoundingClientRect()
      logos.forEach((logo, i) => {
        const r = logo.getBoundingClientRect()
        const dx = p.left + p.width / 2 - (r.left + r.width / 2)
        const dy = p.top + p.height * 0.3 - (r.top + r.height / 2)
        logo
          .animate(
            [
              { opacity: 0, translate: `${dx}px ${dy}px`, scale: "0.25" },
              { opacity: 1, offset: 0.25 },
              { opacity: 1, translate: "0px 0px", scale: "1" },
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
    { threshold: [0, 0.35] },
  )
  io.observe(stage)
}

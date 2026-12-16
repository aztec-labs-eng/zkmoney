import { mountTabs, onFirstView } from "./send"

/** The uses are tabs that switch the stage between the pay page, the split bill and the request
 *  link. Without JavaScript every use shows its text and the stage shows the pay page. */
export function mountReceive(root: HTMLElement, reduceMotion: boolean) {
  const list = root.querySelector<HTMLElement>("[data-receive-uses]")
  const uses = Array.from(root.querySelectorAll<HTMLElement>("[data-receive-use]"))
  const scenes = Array.from(root.querySelectorAll<HTMLElement>("[data-receive-scene]"))
  if (!list || uses.length === 0 || uses.length !== scenes.length) return

  let seen = false
  const play = (scene: HTMLElement) => {
    if (reduceMotion || !seen) return
    void scene.offsetWidth
    scene.classList.add("is-live")
  }

  const show = (index: number) => {
    scenes.forEach((scene, k) => {
      scene.classList.toggle("is-on", k === index)
      scene.classList.remove("is-live")
    })
    play(scenes[index])
  }

  root.classList.add("receive--tabs")
  if (!reduceMotion) root.classList.add("receive--motion")
  list.setAttribute("aria-orientation", "vertical")
  mountTabs(list, uses, scenes, show)
  const stage = scenes[0].parentElement
  if (stage)
    onFirstView(stage, () => {
      seen = true
      const live = scenes.find((scene) => scene.classList.contains("is-on"))
      if (live) play(live)
    })
}

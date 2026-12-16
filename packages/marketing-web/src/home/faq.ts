/** Opens the first question, as the design shows it. The markup cannot carry `open` itself:
 *  structuredData.ts reads each item as a bare `<details class="faq__item">`. */
export function mountFaq(root: HTMLElement, _reduceMotion: boolean) {
  root.querySelector<HTMLDetailsElement>("details.faq__item")?.setAttribute("open", "")
}

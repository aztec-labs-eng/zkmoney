import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { NotFound } from "../../../design-system/src/notFound/NotFound"
import notFound from "./notFound.copy"

/** Renders the design system's 404 in place of `<!-- not-found -->`, so the page ships no script. */
export const fillNotFound = (html: string) =>
  html.replace("<!-- not-found -->", () =>
    renderToStaticMarkup(
      createElement(NotFound, {
        action: createElement("a", { className: "btn btn--primary", href: "/" }, notFound.back),
      }),
    ),
  )

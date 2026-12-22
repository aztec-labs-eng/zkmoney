import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { NotFound } from "../../../design-system/src/notFound/NotFound"
import notFound from "./notFound.copy"

export const fillNotFound = (html: string) =>
  html.replace("<!-- not-found -->", () =>
    renderToStaticMarkup(
      createElement(NotFound, {
        action: createElement("a", { className: "btn btn--primary", href: "/" }, notFound.back),
      }),
    ),
  )

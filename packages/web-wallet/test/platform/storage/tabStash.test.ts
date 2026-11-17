import { tabStashContract } from "../../../../front-core/test/registration/tabStashContract"
import { tabStash } from "../../../src/platform/storage/tabStash"
import { fakeTabStash } from "../../support/tabStash"

tabStashContract("tab storage", () => {
  sessionStorage.clear()
  return tabStash
})
tabStashContract("map fake", fakeTabStash)

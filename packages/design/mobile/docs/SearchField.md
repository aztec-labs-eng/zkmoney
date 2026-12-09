---
category: Navigation
---
The top bar's search tile: an icon and the input. Its rim turns blue while it has focus. `clear` adds a capsule after the text that empties the field while it holds text. `results` show in a panel under it, as the menu shows. `cancel` adds a capsule that closes the search, which the screen reader's escape gesture also presses, and `fill` sets the panel's height so it fills the page under the field, as the top bar's search does while open. `onSubmit` runs on the keyboard's Search key. With `fill`, the field eases its layout into place as it takes or loses focus and as Cancel closes it, unless the phone asks for less motion. On a page of its own, such as Contacts or Send, `alone` makes it a capsule and keeps the panel to the field's width. `disabled` keeps its look and takes no typing, as Wallet's top bar does while a launch waits for the account to open.

The field holds no search logic: the screen owns the query, the focus and what the results are.

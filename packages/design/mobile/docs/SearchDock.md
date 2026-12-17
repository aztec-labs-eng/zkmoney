---
category: Navigation
---
The phone shell's bottom bar, in place of `TabBar`: a round grid button and a search field at full width beside it, at the foot of the screen over the page. The page fades into the canvas under them. The field never collapses: a tap types into it.

The grid button lists the tabs as a stack of pills over the dimmed page, top to bottom, each with its icon on a disc. The open tab takes the action fill, with white words. The button turns into a cross while they show. A tap on a pill opens its tab; the cross, a tap on the dimmed page, Android's back and VoiceOver's escape close them. VoiceOver reads the button by the tabs it lists, and the open one.

Focused, the field opens the search: it rides on the keyboard, with the iOS keyboard's motion, and on Android once the keyboard is up. Its rim and search icon take the focus color, the page dims, and `children`, what the search found, show on a card above the field. The card is no taller than what it holds and stops under the top bar, so a long list scrolls. A cross at the field's end empties it while it holds text. The keyboard's key is Go, `onSubmit`, and it keeps the field focused. The grid button stays beside the field, and leaves the search for its menu. A tap on the dimmed page, Android's back and VoiceOver's escape call `onClose`. `onClosed` follows once `open` turns false and the card has faded out. While the menu or the search is open, `onModalChange` asks the screen to keep the rest out of TalkBack's reach, as VoiceOver's modal view does on iOS. A result row that Go takes shows it with `ListRow`'s `hit`.

`hidden` steps the dock aside, closing what it shows, while a page with its own head is open. `disabled` dims the field and takes no typing. The menu and the card fade in and out, at once when the phone asks for less motion.

The dock's buttons, field, pills and card take the float fill and the dock shadow, not Liquid Glass.

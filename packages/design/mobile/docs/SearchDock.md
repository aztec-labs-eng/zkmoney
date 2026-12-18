---
category: Navigation
---
The phone shell's bottom bar, in place of `TabBar`: a round grid button and a search field at full width beside it, at the foot of the screen over the page, as iOS 26's own search draws it. The page fades into the canvas under them. The field never collapses: a tap types into it.

The grid button lists the tabs as a stack of pills over the dimmed page, top to bottom, each with its icon on a disc. The pills rise out of the grid one after another, the lowest first, and go back into it the top first. The open tab takes the action fill, with white words. The button turns into a cross while they show. A tap on a pill opens its tab; the cross, a tap on the dimmed page, Android's back and VoiceOver's escape close them. VoiceOver reads the button by the tabs it lists, and the open one.

Focused, the field opens the search: it rides on the keyboard, following the iOS keyboard frame by frame, and on Android once the keyboard is up. The grid button steps aside so the field takes its room, and a close button comes in at the field's end. The search icon takes the action color, the page dims, and blurs on iOS 26, and `children`, what the search found, show on the page itself between the top bar and the field, rising as they fade in. They are no taller than what they hold, so a long list scrolls. A cross inside the field empties it while it holds text. The keyboard's key is Go, `onSubmit`, and it keeps the field focused. The close button, a tap on the dimmed page, Android's back and VoiceOver's escape call `onClose`. `onClosed` follows once `open` turns false and the results have faded out. While the menu or the search is open, `onModalChange` asks the screen to keep the rest out of TalkBack's reach, as VoiceOver's modal view does on iOS. A result row that Go takes shows it with `ListRow`'s `hit`.

`hidden` steps the dock aside, closing what it shows, while a page with its own head is open. `disabled` dims the field and takes no typing. Everything comes and goes on one 340 ms curve, the pills 35 ms apart, at once when the phone asks for less motion.

From iOS 26 the dock's buttons, field and pills are Liquid Glass. On iOS before 26 and on Android they take the float fill and the dock shadow, the field's rim takes the focus color while it searches, and the page dims nearly to its own color, with no blur, so the results read clearly on it.

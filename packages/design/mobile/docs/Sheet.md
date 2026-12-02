---
category: Sheets & Modals
---
A modal sheet that rises from the foot of the screen over a dimmed page, the app's counterpart of the web wallet's `Modal` on a phone. It is the system's own sheet, Material's modal bottom sheet on Android and the SwiftUI sheet on iOS. It sizes itself to its content and rises above the keyboard while one shows. On iOS, when the keyboard leaves too little room for all of it, as on iPhone Duo's folded display, it scrolls to its end as the keyboard comes up, so the main button at its foot shows above the keyboard.

With `onClose`, the sheet shows a drag handle, and a swipe down, a tap on the dimmed page, Android's back gesture and VoiceOver's escape gesture close it. Without one, the user cannot leave it, as while a payment is being made. Start its content with a `SheetHead`. A system sheet cannot be drawn inside a story's frame, so its stories open it from a button.

From iOS 26 iOS draws the sheet in its Liquid Glass, which turns opaque as the sheet reaches full height. Earlier iOS and Android fill it with the sheet's color.

Render the page's sheet inside `Sheet.Presence`. iOS must keep a sheet until it has slid away: one taken from under it stays on screen empty and leaves iOS unable to present another. So when the page takes its sheet down, or swaps it for another, `Sheet.Presence` keeps the old one until iOS has dismissed it, and the next one waits. For the same reason, a sheet with several steps, such as the pay sheet, keeps one `Sheet` and changes what it holds.

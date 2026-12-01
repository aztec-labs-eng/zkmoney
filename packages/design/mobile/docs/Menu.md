---
category: Rows & Lists
---
The system's own menu, opened by a tap on what it wraps: a UIMenu on iOS, which grows out of its button with the system's animation, and Material's dropdown menu under its button on Android. Each action has an icon, an SF Symbol that iOS shows beside its label (Android's menu shows the label alone, as its own menus do), a label, `onPress`, and `destructive` for one drawn in the system's red, such as Log out. Picking an action closes the menu and runs it; a tap outside, or Android's back, closes it with nothing run. `label` names the button for VoiceOver and TalkBack, and the face it wraps, such as an `Avatar` without `onPress`, takes no press and no focus of its own. The top bar's menu button is one.

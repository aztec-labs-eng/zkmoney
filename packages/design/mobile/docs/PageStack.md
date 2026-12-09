---
category: Navigation
---

A tab's pages as the platform's own navigation stack, through react-native-screens' `ScreenStack`. A
page opened over another slides in over it and the page under it stays mounted, with what it holds,
until the stack leaves it. Each page fills the stack on the page color.

On iOS the stack is a UINavigationController. A swipe from the left edge drags the open page to the
right over the page under it, which follows a little behind, and the page goes when the swipe passes
the platform's threshold or is quick, and comes back when it falls short. `swipeBack` turns the
swipe off, for a tab's own page and wherever back must wait, as while a sheet is open. When a swipe
takes a page away, `onSwipedBack` tells the app, which drops the page from `pages`. A page the app
drops itself slides away to the right.

Android has no edge swipe of its own in an app's stack: its back gesture and back key reach the app
through `BackHandler`, and the app drops the page. The stack only animates the change.

Put a page's own head, such as `ScreenHeader`, inside the page: the stack shows no bar of its own.

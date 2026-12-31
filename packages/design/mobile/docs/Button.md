---
category: Buttons
---
The redesign's 48-point capsule button, with a label and an optional icon before it. `gradient` (the default) is the action gradient, for a surface's one main action. `secondary` is the quieter control fill, for "Got it", or for Send beside a gradient Receive. `danger` is the bad tone's faint fill with its label in the bad tone, as the web's danger button, for an action that ends something, such as Cancel link on a paylink. It sits on the right of a secondary that backs out, such as Keep link.

A disabled button fades whole. `busy` says its action runs, as while the passkey sheet is up: a spinner takes the icon's place and the button takes no press, without fading. A busy button is usually `secondary`, since the spinner is lost on the gradient. Keep one gradient button per surface.

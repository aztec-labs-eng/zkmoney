# throwaway-web

Throwaway Vite implementation of the zk.money waitlist Figma frames for Linear issue ULT-632.

Source frames:

- `9638:7912`, `1 - Landing Page`
- `9638:8864`, `2 - User verified + Share tag`

The checked-in PNG assets are frame exports from Figma, so the app renders the designs at their native `1280x832` aspect ratio and adds accessible interactive hotspots over the visible buttons.

```sh
pnpm --filter @obsidion/throwaway-web dev
pnpm --filter @obsidion/throwaway-web build
```

---
name: excalidraw-skill
description: Draw a diagram of a code change or a design in Excalidraw and render it to PNG, laid out by place.py and checked by lint_diagram.py. Use when create-pr or linear-issues needs a diagram, or when the user asks for one.
---

# Excalidraw diagrams

A diagram earns its place when a cold reader sees the mechanism faster than prose could tell it. Every choice below serves one **claim**: the sentence the picture must prove. When the claim has no spatial part, such as a rename or a one-line fix, write the sentence instead.

## 1. Write the claim

Read the code first, and use the names it uses. Write three lines before you draw:

```text
Reader:   reviewer of the PR, knows the service, not this module
Question: what does the retry queue change about write ordering?
Claim:    a failed write now retries after newer writes, through RetryQueue.
```

Pick the layout from the question:

- **What did this change do?** A code-change diagram: the change inside its unchanged neighbors, in one layout (section 3).
- **How do two designs differ?** Before and After side by side, with the same positions in both and only the differing edges in an accent color.
- **What does this umbrella deliver?** The parts and how they talk: boxes with labeled arrows.

## 2. Compose and place

- **Title** at the top left: the claim.
- **About 7 boxes.** Label each with at most 4 words, plus an optional second line with a file path or type.
- **Labeled arrows** that say what moves or happens: `claims`, `emits OrderCreated`.
- **Color with meaning:** by change (section 3), or by kind or outcome.
- **Dotted zones** only for real boundaries: a package, a process, a trust zone.
- **At most one rules panel,** a few short lines, only for detail that fits on no mark.
- **A compact shape,** about 4:3 to 16:9. Wrap a long flow into two rows, or run it top-down.

Choose positions on a grid and let `scripts/place.py` build the elements. It sizes boxes to their labels, joins facing sides and puts each arrow label beside its line. Its header and docstrings are the API.

```python
import sys; sys.path.insert(0, "<skill>/scripts")
from place import Diagram

d = Diagram("retry", "A failed write retries after newer writes")
d.zone("svc", 0, 0, 760, 200, "packages/backend/writer")
d.box("api", 40, 70, "WriteHandler", change="context")
d.box("queue", 300, 70, "RetryQueue", sub="retryQueue.ts", change="added")
d.box("db", 600, 70, "Store", change="context")
d.arrow("api", "queue", "enqueue", change="added")
d.arrow("queue", "db", "write")
d.emit()
```

Put the main path in the middle row, starting at the left or top. Leave 80 to 120px between boxes, and 130px or more where an arrow carries a 3-word label. `arrow(..., route="elbow")` turns one corner, and `via=[(x, y)]` bends around an obstacle.

## 3. Code-change colors

Set `change` on boxes and arrows:

| `change` | Look |
|---|---|
| `added` | green stroke, green fill |
| `changed` | amber stroke, amber fill |
| `removed` | red dashed stroke, no fill |
| `context` | gray stroke, no fill |

Put the file path in `sub` on changed boxes, or in the zone title when every box shares one file. Leave detail that lives only in the lines, such as a condition or an off-by-one, to the diff.

## 4. Render, lint, critique

Draw on a private canvas, since port 3000 may be the user's own, and pass the same port to every command:

```bash
export PORT=3417 EXPRESS_SERVER_URL=http://127.0.0.1:3417
CANVAS="timeout 120 npx -y mcp-excalidraw-server@2.1.2"
$CANVAS clear --yes
python3 diagram.py | $CANVAS add
$CANVAS export --out scene.excalidraw
python3 <skill>/scripts/lint_diagram.py scene.excalidraw
$CANVAS render scene.excalidraw --scale 2 --out view-1.png
```

1. Lint the exported scene, not the output of `place.py`. Fix every FAIL and rerun until it passes.
2. Render to a new file name each time, so you never view a stale image. View it.
3. Critique it in three lines. **Squint:** the eye should land first on the claim's subject. **Remove:** name one box, arrow or word that can go, and remove it or say why it stays. **Claim:** restate the claim from the picture alone; it should match.
4. Check the image for what lint misses: a clipped or wrapped label, a label on an arrowhead.

Done when lint passes and the critique matches the claim. `npx -y mcp-excalidraw-server@2.1.2 help <command>` documents every other canvas command.

## Gotchas

- The hand font lacks `→`, `≤`, `•` and subscripts. Write `->`, `<=`, `-` and `n1`.
- Free text loses leading spaces, so write each rule on its own line, without indents.
- Lint reads a text element with id `<id>-label` as the label of `<id>`. Name a title you add by hand `<id>-title`.

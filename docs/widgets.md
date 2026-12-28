# Widgets

A widget says which fields it needs and draws them. visorHUD handles stale and lost data before `draw` is called.

```ts
import { defineWidget } from "visorhud";

defineWidget("grip", {
  label: () => "GRIP",                    // used in the red "GRIP LOST" flag
  needs: () => ["custom.grip_force"],     // if one is stale, the widget is marked stale
  optional: ["custom.grip_temp"],         // null unless live
  draw({ pen, box, values }) {
    const force = values["custom.grip_force"];
    pen.text(typeof force === "number" ? `${force.toFixed(1)} N` : "---", box.x, box.y + box.h / 2);
  },
});
```

- Draw inside `box`, in screen pixels. Multiply your own sizes by `pen.s`.
- Use `pen.color`, and `pen.tint(color)` for any other colour, so that a stale widget turns grey.
- A value can be `null` ("no data"). Show `---`.
- Never keep a value in `memory` to draw it later. That would get around the stale check.

Built-in widgets are in `web/src/widgets.ts`. To use a widget with the Python server, add it there and run `npm run build`.
In your own web page, use the library directly: `new Hud(canvas)`, `hud.setLayout(...)`, `connect(hud, url)`, `hud.start()`.

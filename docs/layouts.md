# Layouts

A layout is a JSON file. Use it with `visorhud demo --layout my-layout.json` or `visorhud.start(layout="my-layout.json")`.
Built in: `fpv-drone`, `rover` and `robot` (no GPS) (see `src/visorhud/layouts/`).

```json
{
  "visorhud": 1,
  "name": "Gripper arm",
  "limits": { "custom": [0.5, 2] },
  "widgets": [
    { "type": "status", "anchor": "top-left", "x": 40, "y": 30, "w": 220, "h": 60 },
    { "type": "readout", "anchor": "bottom-left", "x": 40, "y": 40, "w": 160, "h": 56,
      "options": { "field": "custom.grip_force", "label": "GRIP", "unit": "N", "decimals": 1, "caution_above": 40 } }
  ]
}
```

- Sizes are for a 1600 x 900 screen and scale with the window. Landscape works best; on a tall phone, widgets can overlap.
- `anchor`: `top-left`, `top`, `top-right`, `left`, `center`, `right`, `bottom-left`, `bottom`, `bottom-right`.
  `x` and `y` move the widget inward from there.
- `limits`: seconds until a group is `[stale, lost]`. Up to 60, and they cannot be turned off.

| Widget | Shows | Options |
|---|---|---|
| `horizon` | roll and pitch ladder | `fov` vertical camera angle in degrees (50), `step` (10) |
| `compass` | heading tape | `span` degrees shown (90) |
| `tape` | any number on a moving scale | `field`, `label`, `unit`, `side`, `step`, `span`, `decimals`, `scale` |
| `readout` | any value | `field`, `label`, `unit`, `decimals`, `scale`, `align`, `caution_above`, `caution_below` |
| `battery` | charge, voltage, current | `low` (30), `critical` (15) |
| `status` | mode, armed | |
| `gps` | fix, satellites, hdop | |
| `targets` | boxes from `detections`; its own place is only used for the "lost" flag | |
| `warnings` | your warnings, worst first | |
| `minimap` | track and way home, north up, no map tiles | `frame`: `"local"` draws metres from the start, for robots without GPS |

The horizon only lines up with the real one if `fov` matches your camera, the camera points straight ahead,
and the widget is at `center`.

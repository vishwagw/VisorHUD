# State format (version 1)

Send any part, at any rate. Send a value each time you measure it, **even if it has not changed**: a value that
stops arriving becomes stale. `None`/`null`, NaN and infinity mean "no data" and are shown as `---`.

| Group | Fields | Stale after | Lost after |
|---|---|---|---|
| `attitude` | `roll` (deg, right side down is positive), `pitch` (deg, nose up is positive) | 0.5 s | 2 s |
| `heading` | `deg` (0 to 360, clockwise from north), or just a number | 0.5 s | 2 s |
| `position` | `lat`, `lon` (deg), `alt_msl`, `alt_rel` (m) | 2 s | 6 s |
| `local` | `x`, `y` (m from the start), `yaw` (deg, counter-clockwise, 0 along x). For robots without GPS | 1 s | 4 s |
| `velocity` | `ground`, `air`, `climb` (m/s, up is positive) | 1 s | 4 s |
| `battery` | `percent`, `voltage` (V), `current` (A) | 5 s | 15 s |
| `link` | `quality` (%), `latency_ms` | 3 s | 10 s |
| `gps` | `fix` (text such as `3D`), `sats`, `hdop` | 3 s | 10 s |
| `status` | `mode` (text), `armed` (true/false) | 3 s | 10 s |
| `home` | `lat`, `lon` | never | never |
| `detections` | list, see below | 0.5 s | 1.5 s |
| `warnings` | list, see below | 3 s | 10 s |
| `custom` | any names you like: number, text or true/false | 2 s | 6 s |

An unknown group or field is an error, so typing mistakes do not go unnoticed. `sim` is reserved for the demo.

**Detections** replace the whole list each time. `box` is `[x, y, width, height]` as fractions of the video frame
(0 to 1), from its top left corner. Send `[]` when there is nothing: that means "looked, found nothing".

```json
{"detections": [{"box": [0.4, 0.5, 0.1, 0.1], "label": "person", "id": 7, "confidence": 0.9, "selected": true}]}
```

**Warnings** replace the whole list too. `level` is `info`, `caution` or `critical`.
Once you have sent warnings, keep sending the list (also when it is empty).

```json
{"warnings": [{"text": "Motor hot", "level": "caution"}]}
```

**Delay.** If a value was measured some time before you send it, say so: `hud.update(..., age_ms=120)`, or
`"age_ms": 120` in the JSON message. Late data never replaces newer data.

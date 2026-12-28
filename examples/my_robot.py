"""Show your own values. Replace the made-up numbers with your sensors."""
import math
import time

import visorhud

hud = visorhud.start(layout="rover")
print(hud.url)
while True:
    t = time.monotonic()
    hud.update(
        heading=(t * 10) % 360,
        attitude={"roll": 5 * math.sin(t), "pitch": 2 * math.cos(t)},
        velocity={"ground": 1.5},
        battery={"percent": 81},
        status={"mode": "MANUAL", "armed": True},
        custom={"motor_temp": 52},
    )
    time.sleep(0.05)

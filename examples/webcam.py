"""HUD over a webcam or an RTSP stream. Needs: pip install ".[video]" """
import sys

import cv2

import visorhud

source = sys.argv[1] if len(sys.argv) > 1 else 0  # or "rtsp://..."
camera = cv2.VideoCapture(source)
hud = visorhud.start()
while True:
    ok, image = camera.read()
    if not ok:
        break
    hud.frame(image)
    # Run your detector here, then: hud.update(detections=[{"box": [...], "label": "..."}])
hud.wait()  # the HUD now says VIDEO FROZEN

# Contributing

```bash
pip install -e ".[mavlink,dev]" && python -m pytest
cd web && npm ci && npm run check && npm test && npm run build
```

`src/visorhud/static/` and `docs/demo/` are built from `web/` and are committed, so that people can install
from GitHub without Node. Run `npm run build` before you commit; CI checks it.

The ROS tests run by themselves when ROS 2 is sourced, and are skipped otherwise.

Three rules:

1. **Old data must never look live.** Do not store a value in a widget's memory and draw it later.
2. **Unknown is not zero.** An adapter must turn "not available" codes into `None`.
3. **Display only.** visorHUD never sends commands to a vehicle.

Do not copy code from GPL projects. visorHUD is Apache-2.0, and contributions are accepted under that license.

Good first contributions: an MSP (Betaflight) adapter, new layouts, new widgets.

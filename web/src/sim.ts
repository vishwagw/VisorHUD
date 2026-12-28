/** Same made-up vehicle as src/visorhud/sim.py, for the page without a server. */
export type Groups = Record<string, unknown>;

export function sample(kind: "drone" | "rover", t: number): Groups {
  const s = Math.sin, c = Math.cos, rover = kind === "rover";
  const [radius, speed] = rover ? [40, 2.4] : [180, 14];
  const w = speed / radius, a = w * t;
  const north = radius * s(a), east = radius * (1 - c(a));
  const heading = ((a * 180) / Math.PI) % 360;
  const roll = rover ? 3 * s(t * 1.7) + 1.5 * s(t * 4.1)
    : (Math.atan((speed * w) / 9.81) * 180) / Math.PI + 9 * s(t * 0.45) + 1.2 * s(t * 2.3);
  const pitch = rover ? 4 * s(t * 0.6) : -4 + 5 * s(t * 0.31);
  const alt = rover ? 0 : 62 + 14 * s(t * 0.2), climb = rover ? 0 : 2.8 * c(t * 0.2);
  const battery = Math.max(8, 87 - t * 0.12), lat0 = 7.2083, lon0 = 79.8358;
  return {
    attitude: { roll, pitch },
    heading: { deg: heading },
    position: { lat: lat0 + north / 111_320, lon: lon0 + east / (111_320 * c((lat0 * Math.PI) / 180)), alt_msl: alt + 4, alt_rel: alt },
    velocity: { ground: speed + 0.05 * speed * s(t), climb },
    battery: { percent: battery, voltage: 13.6 + (battery / 100) * 3.1, current: 11 + 2 * s(t * 0.8) },
    link: { quality: 88 + 8 * s(t * 0.13), latency_ms: 38 + 6 * s(t * 0.9) },
    gps: { fix: "3D", sats: 14, hdop: 0.8 },
    status: { mode: rover ? "AUTO" : "LOITER", armed: true },
    home: { lat: lat0, lon: lon0 },
    detections: [{ id: "7", label: rover ? "person" : "vehicle", confidence: 0.91, selected: true,
      box: [0.42 + 0.16 * s(t * 0.23), 0.62 + 0.03 * s(t * 0.7), 0.07, 0.09] }],
    warnings: [],
    custom: { motor_temp: 46 + 5 * s(t * 0.1), tilt: Math.abs(pitch) },
    sim: { roll, pitch, heading, alt: Math.max(alt, 1.2), north, east },
  };
}

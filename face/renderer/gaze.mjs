// Where should the eyes look? dx, dy = cursor position minus the face centre, in screen pixels.
// Returns nx, ny in -1..1 (soft curve, so the eyes keep tracking far across the screen).
export function gaze(dx, dy, reach = 520) {
  return { nx: Math.tanh(dx / reach), ny: Math.tanh(dy / reach) };
}

// Turn an audio level into a smooth 0..1 "how loud is Ultron talking" value.
export function loudness(rmsValue, floor = 0.01, ceil = 0.25) {
  const v = (rmsValue - floor) / (ceil - floor);
  return Math.max(0, Math.min(1, Math.sqrt(Math.max(0, v))));
}

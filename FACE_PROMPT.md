# The face prompt

The face is already built for you in `face/renderer/face_sdf.mjs` (it's what the setup installs). Use these prompts
in Claude Code to **rebuild it from scratch** or to **restyle it** like a designer would.

## Build the face (paste into Claude Code, inside your `ultron` folder)

```text
Build Ultron's face for this project in face/renderer/face_sdf.mjs as one WebGL2 fragment
shader that raymarches a signed-distance-field robot head (no three.js, no downloaded models,
textures or fonts, so it works offline). Keep the same exports and API: createFace(canvas)
returning setState(idle|listening|thinking|speaking), setMood(calm|angry), setAmplitude(0..1),
setGaze(-1..1, -1..1), setTheme(ultron|jarvis), plus renderOnce and dispose.

Design: an ORIGINAL robot face. Do not copy Marvel's Ultron or any movie character, and don't
use a reference image of one. Make our own, sleek and premium:
- dark mirror chrome as the main surface: a mostly black studio with a few narrow, very bright
  strip lights, so the metal reads as black chrome with crisp white edge highlights
- a diamond-shaped skull with a centre keel, slit eyes in deep sockets, V-shaped brows,
  a hinged jaw and a sleek slot for a mouth
- layered curved blade plates around the face, and two tall sweeping blades framing the head
  on each side, with sharp tips
- one slim crest blade from the crown to the brow with a red light line cut into it
- red light (#ff1a0a, white-hot in the cores) leaking from thin seams between every plate,
  with a warm glow in the centre of the face; accumulate the glow along the ray instead of
  using a bloom pass
- the eyes are the brightest thing on screen: white-hot core, strong red bloom, a slight flicker
- a thin halo ring of arcs and ticks behind the head, and a few rising embers
- transparent background with premultiplied alpha, so it floats on the desktop

Behaviour:
- the eyes and head follow the mouse cursor (setGaze), softly
- idle: the glow breathes slowly, the head sways a little, it blinks now and then
- listening: eyes widen, the seams brighten, ripple rings behind the head
- thinking: a scan line sweeps the face and the eyes scan left and right
- speaking: the jaw opens and the mouth slot glows with the amplitude
- angry: the brow drops, the eyes narrow into brighter slashes, the glow flickers, a tiny tremble
- jarvis theme: swap every red for cyan-blue
Keep it at 60fps on a MacBook: cap the march at about 96 steps and use a bounding-volume
early-out.

When you're done, run: cd face && npm run screenshots
and show me docs/screenshots/face-speaking.png and face-angry.png.
```

## Restyle it (one change at a time)

Talk to Claude like you'd talk to a designer. It changes just that part:

- "Make the eyes glow brighter when it's angry."
- "Make the face smaller and put it in the top-right corner."
- "Make the halo spin slower when it's idle."
- "Make the crest blade taller and the red seams a bit thicker."
- "Give it a blue Jarvis look when the Jarvis voice profile is on." (already there: `face: jarvis`)

After any change: `cd face && npm run screenshots` to see every state without opening the app.

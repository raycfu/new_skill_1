# The face prompt

Ultron's face is one HD image, `face/assets/ultron-face.png`, brought to life by
`face/renderer/face_image.mjs`: the red seams breathe and bloom, the eyes pulse and blink, the head
tilts toward your mouse, a light sweeps across the chrome, a scan line runs while it thinks, the mouth
glows when it talks, and it turns hotter and redder when it's angry. If the image is missing, Ultron
falls back to the 3D shader face in `face/renderer/face_sdf.mjs`.

## Make your own face image (the easiest way to change the look)

Generate an image with any image model (ChatGPT, Gamma, Higgsfield...) and save it over
`face/assets/ultron-face.png`. Then run `cd face && npm run screenshots` to see it in every state.

```text
Ultra high resolution, perfectly symmetrical, front-facing portrait of an ORIGINAL sci-fi robot AI
head (a new character, not Marvel's Ultron or any existing character). Square, the head centred and
filling about 80% of the height, on a PURE BLACK background with nothing else in the frame: no text,
no UI, no logo, no border. Design: a sleek, menacing, premium robot helmet made of polished mirror
chrome and dark gunmetal, built from many layered, overlapping curved armour plates and blades like
feathers, with tall sweeping curved blades on both sides framing the head and a slim central crest.
Thin seams between every plate leak intense red-orange light from inside, as if the head is full of
fire. A bright vertical red light line runs down the centre of the forehead. Two narrow, angled,
glowing eyes with white-hot cores and a strong red glow. A narrow glowing slot for a mouth. Crisp
white specular highlights on the chrome edges, deep black reflections, cinematic rim light, studio
product render, razor-sharp detail, no blur.
```

Keep the black background and the red glowing seams: Ultron finds the glow and the eyes in the
image by itself. If the glow looks off, tune the numbers at the top of `face_image.mjs`
(`glowThreshold`, `glowRedness`, `headFit`, `eyeRect`).

The prompts below **rebuild the 3D shader face** (the fallback) from scratch, or **restyle** either face.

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
- "Make the mini face a bit bigger." (sizes: right-click > Size, or `ULTRON_FACE_SIZE=mini|small|large` in `.env`;
  the window sizes are `SIZES` in `face/main.js`, the round face and caption card are in `face/renderer/style.css`)
- "Put the caption card above the face instead of next to it."
- "Make the halo spin slower when it's idle."
- "Make the crest blade taller and the red seams a bit thicker."
- "Give it a blue Jarvis look when the Jarvis voice profile is on." (already there: `face: jarvis`)

After any change: `cd face && npm run screenshots` to see every state without opening the app
(the large face, plus `face-mini.png` and `face-mini-speaking.png`; add `-- --mini-extra` for the mini
face's hover, listening, thinking, approval and angry looks).

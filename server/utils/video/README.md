# Nafyn video toolkit (`server/utils/video/`)

Make a video from code: moving text and pictures, motion blur, safe-area checks, audio from files, an MP4 out. Built for
the year-end Highlight Reel (`server/utils/reel/`, `server/core/insightsReel.ts`) and written to be reused for any other
video, by people and by AI coding agents.

Import everything from the folder (`import { ... } from "~~/server/utils/video"`, or a relative path in scripts and tests).
It uses no Nitro auto-imports, no database and no network unless you ask for an online picture, so it runs under `bun test`
and `bun scripts/x.ts`. Drawing is `@napi-rs/canvas` (Skia, the browser's 2D canvas API); encoding is the bundled
`ffmpeg-static`.

## The model

A `Composition` is `{ width, height, fps, scenes[], audio? }`. A `Scene` is `{ name, duration, draw(ctx, t, frame), motion?(t), audio? }`:
`draw` paints the scene at `t` seconds from its start on a context the size of the frame. Scenes play one after another;
transitions are done inside scenes (a scene animates itself in and out), so any scene can be drawn alone at any time.

```ts
const composition: Composition = {
    width: 1080, height: 1920, fps: 30,   // 9:16, Nafyn's shared-image ratio (DESIGN.md "Sharing")
    scenes: [{
        name: "hello",
        duration: 3,
        draw(ctx, t) {
            ctx.fillStyle = "#000"; ctx.fillRect(0, 0, 1080, 1920);
            const p = animate(t, 0.2, 0.8, "easeOutCubic");           // 0 -> 1 over 0.8 s from 0.2 s
            const text = layoutText(ctx, "Hello", { maxWidth: 960, size: 200, minSize: 80, maxLines: 1 });
            drawTextLayout(ctx, text, 60, 800 + (1 - p) * 300, { opacity: p });
        },
        motion: (t) => 1 - windowProgress(t, 0.2, 0.8)               // blur while it moves
    }]
};
await renderComposition(composition, { output: "/tmp/hello.mp4" });   // the file
const png = renderStill(composition, 1.5);                             // or one frame, to look at it
```

## What is in it

| File | What it gives |
| --- | --- |
| `geometry.ts` | `Rect`, `insetRect`, `rectContains`, `overflowOf`, `keepInside` (anti-clipping: moves a rectangle back inside its bounds), `fitRect` (cover / contain / fill with a focus point: the crop of a picture into a box) |
| `easing.ts` | `ease`, `animate(t, start, duration, easing)`, `windowProgress`, `lerp`, `remap`, 17 named curves |
| `timeline.ts` | `track(keyframes)` -> `{ at(t), speedAt(t) }`, `stagger` |
| `color.ts` | `contrastRatio`, `ensureContrast` (bends a background until white/black text reaches a ratio, hue kept), `pickContrastText`, `dominantColor` of a picture |
| `fonts.ts` | `registerFonts()` (Instrument Serif regular + italic), `sansFamily()`, `fontString()` |
| `images.ts` | `loadImage({ path } \| { url, options } \| { bytes })`: online pictures only from an explicit host allowlist, https, redirects re-checked, size cap, timeout (SSRF-safe); `placeholderImage` |
| `draw.ts` | `drawImageFitted` (crop/fit + rounded or circular clip), `withTransform` (move / scale / rotate / fade around an anchor), `fillVerticalGradient` |
| `text.ts` | `layoutText` (wraps by word, by character for CJK or a too-long word, shrinks from `size` to `minSize`, then cuts with "…"; mixed styles as runs), `drawTextLayout`, `drawSingleLine`, `layoutRect` |
| `bounds.ts` | `BoundsGuard` (tell it each element's rectangle per frame, it reports what leaves the safe area or overlaps an exclusive element), `contentBounds` (the box of the painted pixels of a picture) |
| `motion.ts` | `FrameRenderer`: motion blur by temporal supersampling - the frame is the average of several instants inside the shutter, so any motion blurs |
| `audio.ts` | `AudioClip`, `excerptStart` (where to start an excerpt, never past the end), `buildAudioFilter` (resample, fade, delay, mix, limit, cut to the video's length) |
| `encoder.ts` | `buildFfmpegArgs` (pure), `FfmpegEncoder` (raw RGBA frames in, H.264/AAC MP4 out, backpressure) |
| `composition.ts`, `render.ts` | `Composition`, `Scene`, `renderComposition`, `renderStill` |

## Rules of thumb

- **Draw inside the safe area** and tell the guard: `guard.track("title", rect)` for every element, `new BoundsGuard(safeArea)`, pass it to `renderComposition({ guard })` or `renderStill(c, t, guard)`, check `guard.violations` (tests and `bun run reel:preview` do, and exit 1). A full-bleed background is `{ allowOutside: true }`. Text never needs a manual size check: `layoutText` with `maxWidth` / `maxHeight` / `maxLines` / `minSize` fits it and tells you the rectangle it took.
- **Set `motion(t)` on a scene** (0 still .. 1 fast; `track(...).speedAt(t)` is a good source). Still frames are drawn once; moving ones up to 8 times and averaged, which costs time, so keep the intensity honest.
- **Text contrast**: pure white or black, on a background kept at 7:1 (`ensureContrast`); darken a picture under type with a translucent black, never tint the type (DESIGN.md "Contrast").
- **Online pictures**: there is no default allowlist on purpose. Prefer a local file (`.data/art` cover cache, `getCachedCover`) when the server already has the picture.
- **Audio** clips are files on disk (the user's library); give each an `excerptStart` and fades; clips that overlap in time crossfade. With no clip the video gets a silent track so every player accepts it.
- **Do not block the server**: `renderComposition` yields to the event loop after every frame and runs ffmpeg with two threads by default. Run one render at a time (the reel scheduler does).
- **Exports must not collide with Nitro auto-imports** (they are scanned from `index.ts`): that is why the toolkit says `clampNumber` and `pickContrastText`, not `clamp` and `pickTextColor`.
- Fonts: the server only has Instrument Serif (bundled) and whatever the host provides; a name in a script no installed font covers is drawn with the canvas' fallback or as boxes. The Docker image installs `font-noto-cjk` for that reason.

## Try it

```bash
bun run reel:preview                   # stills of every card of the highlight reel, made-up data
bun run reel:preview --video           # + the MP4
bun test tests/video tests/reel        # the toolkit and the reel's tests
```

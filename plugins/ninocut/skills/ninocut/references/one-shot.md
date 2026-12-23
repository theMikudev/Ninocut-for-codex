# The One-Shot rule

**Every video is a One-Shot** — one continuous, flowing shot — unless the user explicitly asks for scenes, cuts or a montage.

A One-Shot does not mean "static frame" or "one clip". It means the viewer never experiences a hard break: the camera keeps travelling, elements keep moving, and every change of topic happens *inside* the same continuous visual space. The video feels like one confident gesture from first frame to last.

## What breaks the One-Shot (avoid unless requested)

- Two or more unrelated scenes swapped by a cut, fade-to-black or jump.
- Multiple video/image clips placed back-to-back on a video track so the background jumps from one picture to another.
- Camera teleporting to a new framing (no intermediate motion).
- Abrupt audio changes: stopping one track and starting an unrelated one with no blend.
- Slideshow pacing: one static title card after another.
- Disconnected visual ideas that share only the topic, not the frame.

## What creates One-Shot flow

Think of the video as a camera moving through one evolving space for its whole duration.

**Continuous camera rig.** Put the moving world under a camera-like group node (or set the project scene). Animate the camera group's position, scale and rotation with smooth keyframes across the whole video: slow push-ins on a line of text, drift + zoom to the next element, gentle rotation while travelling, a quick pull-back to reveal. Easing is smooth (ease-in-out/cubic/bezier); keep velocity continuous at beat boundaries so the camera never "stops dead" and restarts.

**Evolving layers, not replaced scenes.** Every object lives in the same world and is revealed by motion:

- Elements enter from off-frame or grow from a point, travel with the camera and settle into position.
- The outgoing element transforms into or hands over to the next one (a card grows into a full-screen panel; a line of text becomes a progress bar; a circle becomes the play button).
- Wipes and masks are moving shape layers that travel across the frame and *become* part of the next composition (not a black curtain).
- Parallax: background, mid-ground and foreground layers move at different speeds during one continuous camera push, giving depth without cuts.

**Continuous background.** One background treatment evolves for the full video: a slow gradient shift, animated noise/particles, a looping 3D space, a blurred photo that drifts. Colour, light and grain stay related from start to finish. Small continuous ambient motion (floating shapes, slow rotation, drifting grid) keeps every frame alive even when the topic changes.

**Match-move topic changes.** When moving from the hook to the problem to the solution to the call to action, anchor the change in something visible: the same accent shape moves and redraws, the camera follows a line that becomes the next heading, a highlighted word expands into the next panel. The viewer's eye travels; it never jumps.

**Kinetic typography.** Text is part of the motion: lines slide in on the camera move, words highlight, underline and flow out as the camera leaves. Keep text large, short and readable at preview size and on the target platform (safe margins, contrast).

**Optional 3D fly-through.** A 3D scene (imported glTF/GLB via Mesh3D) with an animated camera is an excellent One-Shot world when the topic benefits from real depth — see the upstream `3d-scenes` skill.

## Audio: one continuous bed

- **Music/ambience**: a single continuous bed spanning the whole video with a short intro and an ending that resolves (fade or musical hit synced to the final frame). No hard swaps between unrelated tracks.
- **Voice-over**: generated line by line (or sentence by sentence) for control, then laid contiguously on the voice track. Time visual beats to the actual generated durations — measure them, don't guess. Keep gaps between lines short and natural; let the words lead the pacing.
- **Ducking**: lower the music under the voice (static gain, or an animated gain envelope/fade so it breathes) and bring it back up for the outro.
- **SFX**: sparse accents tied to visible motion — whooshes on camera moves, ticks on text/UI reveals, soft impacts on landings. Sound and image must land on the same frame.
- **Silence is allowed**: if the brief says no music, leave it out rather than forcing a generic bed.

## Beat sheet first

Before building, write a compact beat sheet as a table or list. Example shape:

| Beat | Time | Camera / flow | On-screen content | Voice line | SFX |
| --- | --- | --- | --- | --- | --- |
| 1 Hook | 0.0–3.0 s | Slow push-in from dark, title scales in | Brand name + short hook line | "Meet the fastest way to …" | soft riser → tick |
| 2 Problem | 3.0–7.5 s | Camera drifts right and zooms to card 2 | Problem card slides in from right | "Editing takes hours …" | whoosh at 3.0 s |
| 3 Solution | 7.5–13.0 s | Continue drift, card 2 morphs into a dashboard | Feature chips pop in sequence | "One flow does it all …" | UI ticks on pops |
| 4 Proof / detail | 13.0–18.0 s | Gentle pull-back, zoom on metric | Animated number + icon | "Teams ship 3× faster …" | accent whoosh |
| 5 CTA | 18.0–22.0 s | Settle and push to logo + call to action | Logo, URL, button | "Start your first video today." | final hit + tail |

Make the flow column a single sentence per beat that starts from where the previous beat ended ("from card 2 we drift right …"). If any row would need "cut to", redesign it as a movement.

## Build order that keeps the flow

1. Set project canvas, fps and duration to the beat sheet.
2. Build the **world**: background, camera rig/group, persistent ambient layers.
3. Lay in the **motion backbone**: camera keyframes across the whole duration so the flow exists before details.
4. Add content beat by beat, reusing hint/settle/exit motions with consistent style and easing.
5. Audio: music bed → voice-over (measured) → SFX sync → ducking → listen-check levels via audio stats.
6. Validate, render preview frames at every beat boundary and mid-beat, build a contact sheet, and watch for pops, dead frames, overlapping text, jitter at keyframe joins, and audio drift.

## QA checklist

- Watch the contact sheet from first to last frame: can you describe it as one continuous move? Any row that jumps fails.
- Between consecutive preview frames, camera position/zoom changes smoothly; no sudden reversals or freezes.
- Every topic change has a visible carrier (moving shape, camera move, morph) and a matched audio event when appropriate.
- Text is readable at the target size: no clipped words, no overlaps with logos/captions, safe margins respected.
- Voice lines match the script, start/end inside their beats, and the music never masks them.
- First frame is intentional (not an empty flash if that isn't the design) and the last frame holds long enough to read the CTA/logo.
- Final render matches the approved preview settings; report the output path and verification facts.

## When the user asks for scenes or cuts

Only when the user explicitly wants separate scenes, a montage, or hard cuts: still plan each scene, use clean transitions, and keep music/voice continuity. Until they say so, assume One-Shot.
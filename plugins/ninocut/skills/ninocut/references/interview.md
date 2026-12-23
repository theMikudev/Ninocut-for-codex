# Interview before starting a video

The interview happens **before any authoring**. Its job is to turn a vague wish into a brief both sides agree on, without overwhelming the user. Ask in the chat, in one batched, friendly message. Skip anything already answered in the conversation, in project files, or by an existing brief. Never invent a "yes" for the user.

A good default opener:

> Before I start, a few quick questions so the video fits what you have in mind. Answer only what matters to you — I'll suggest defaults for the rest.
>
> 1. **Concept** — Do you already have a concept or script, or should we develop the idea together?
> 2. **Background sound** — Do you want music or ambience? What mood and energy (calm, warm, driving, cinematic …), and should it sit under a voice-over?
> 3. **Assets & backgrounds** — Do you have footage, images, backgrounds, logos or brand colours I should use (paths please), or should I look for suitable material on the web?
> 4. **Sound effects** — Do you have your own SFX, or should I design/search fitting whooshes, ticks and accents?
> 5. **Voice-over** — Should the video have a voice? Which language and tone, and who writes the lines?
> 6. **Delivery** — How long should it be, which aspect ratio/platform (16:9 landscape, 9:16 vertical, 1:1 square), and which output format/fps?

## 1. Concept: existing concept vs. guided co-development

- **Existing concept**: the user brings an idea, script, storyboard, reference video, brand guide or even a finished voice track. Collect everything (files, links, exact wording). Ask clarifying questions only where the material is silent (e.g. length, call to action). Confirm the brief and a short beat sheet before building.
- **Guided co-development**: the user has only a goal or rough idea. Ask for topic, audience, the one message or feeling the viewer should keep, and any hard constraints (brand, length, platform). Then propose **2–3 distinct concepts**, each a one-sentence pitch plus why it works as a One-Shot flow. Let the user pick or blend; do not start building before they choose. Check in at milestones: concept → beat sheet → rough preview → polish.

## 2. Background sound

Ask whether there should be background sound at all, then mood, energy and role:

- **Role**: carry the piece alone (music-driven), or sit under a voice-over/SFX (supporting bed)?
- **Mood & energy**: e.g. calm/ambient, warm/optimistic, techy/minimal, punchy/upbeat, cinematic/tension.
- **References**: any track, artist or playlist whose feel fits (do not copy protected music; use references as direction).
- **Silence**: a video with deliberate silence or only sparse ambience is valid — confirm it if the user wants a quiet piece.
- If background sound is wanted: pick or produce a continuous music bed (search for a royalty-free/CC0 track that fits the licence and asset rules, generate/compose one with NinoCut audio tools or an approved external tool, or ask the user for their track). Record the source/licence in the brief. Keep one continuous bed for the One-Shot and duck it under the voice.

## 3. Assets and backgrounds: user-owned vs. web-found

Ask directly which applies:

- **User assets**: videos, photos, illustrations, backgrounds, logos, fonts, brand colours, sound files. Ask for paths/links and any usage or placement rules (logo clear space, forbidden colours, mandatory legal line). Copy them into the project via `asset import`; never alter the originals.
- **Web-found / generated material**: the user has nothing or wants fresh material. Confirm which is allowed — searching and downloading suitable freely licensed media, generating images/illustrations, 3D models, CSS/SVG scenes built by you, or a mix. Prefer assets with clear licences; when downloading, check the source page and note the licence and origin. Do not download copyrighted brand assets without the user's go-ahead.
- **Backgrounds** specifically: a single evolving background (gradient, parallax photo, 3D space, particle field) suits the One-Shot flow far better than multiple unrelated backdrops. Confirm the look (dark/light, colours, minimal vs. rich) in the brief.

## 4. Sound effects: existing library vs. searched/synthesized

- **Existing SFX**: the user provides files or a library folder. Ask for paths and get an overview (names/durations), then pick what fits each beat.
- **Searched/synthesized**: you source licenced SFX or synthesize simple sounds (NinoCut audio tools, procedural noise, shapes built from audio you can generate). Keep them sparse and synced to visible motion (whooshes on moves, clicks on UI pops, impacts on landings).
- **Density**: ask "sparse and tasteful, or punchy and dense?" — and respect it. Too many SFX ruin a clean explainer.

## 5. Voice-over

Ask early whether the video should have a voice, because it shapes the script, pacing and TTS decision:

- Needed? Language, tone (warm, confident, playful, neutral), first/third person, approximate word count, call to action.
- Who writes the lines: the user provides a script, or you draft it and the user approves before synthesis.
- If the user is unsure whether a voice helps: describe the trade-off for the concept (a voice explains; without one the visuals and text must carry more) and recommend one.
- Once the answer is "yes, with a voice" (or "maybe"), follow `voice-and-tts.md` **before promising a voice quality**: check existing providers, then decide local bundled TTS vs. cloud. On a weak PC, or when the user expects a premium/non-English voice, ask for an ElevenLabs or Fish Audio account/API key (see the reference).
- If the user wants a voice but has no TTS option available, explain the options and fall back to on-screen text with their agreement rather than shipping a silent "voice-over" cut.

## 6. Delivery and basics

Confirm: working title, target length (seconds), aspect ratio/platform (16:9 landscape, 9:16 vertical, 1:1 square, custom), fps, final format/codec (MP4 H.264 is the safe default), captions/subtitles (burned in or none), where the project and output should live, and whether the user wants a separate audio-only or still export. If the user has no preference, propose defaults in the brief and mark them as suggestions.

## Practical rules

- **Batch, don't interrogate.** One message with the six groups; then at most one round of follow-ups.
- **Give suggestions when the user is unsure.** "If you don't have a preference, I'd suggest 20 s, 16:9, warm tech minimal music, no voice, light SFX."
- **"Just do it"** means the user delegates the open answers: choose sensible defaults, state them in the brief you confirm in one short message, and proceed. It does not mean skip the brief.
- **Write the brief down.** Keep a compact brief in the conversation (or a `brief.md` in the project folder): goal, concept, length/aspect, music, assets + origins, SFX, voice + script, delivery. Everything you build must trace back to it.
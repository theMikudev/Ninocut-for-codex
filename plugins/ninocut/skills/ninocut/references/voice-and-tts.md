# Voice-over and TTS

Voice-over is often what makes a One-Shot land — but it has to be *good* and *reliable*. Decide deliberately, check what the machine can do, and only then synthesize. Never promise a voice quality you have not produced.

## 1. When to add a voice

Add voice-over when the video tells a story, explains something or has a call to action that words carry better than text alone — and either:

- the local machine can run NinoCut's bundled TTS models well (English lines, small ONNX models), or
- the user provides access to a cloud voice (ElevenLabs or Fish Audio).

Do **not** force voice lines when:

- the brief says no voice / music-only / pure visual loop;
- TTS is unavailable and the user prefers text on screen instead (fall back to on-screen typography with their agreement);
- the piece is clearly carried by typography and motion.

If the user wants a voice but quality matters, say honestly which option you recommend and why.

## 2. Check what already exists

Use the tool status first — it summarises NinoCut's AI providers without exposing keys:

- `ninocut.status` → `tts.providers[]` with `id`, `mode` (`bundled` / `command` / `http`), `model`, `language`, `voice`, `hasApiKey`; `tts.configPath` once the file exists.
- `<binary> ai providers --json` — providers from NinoCut's config (redacted keys).
- `<binary> ai models list --json` — installed local model directories.
- `<binary> ai models presets --json` — curated local presets (TTS and STT).

If a TTS provider is already configured and installed, use it. Pick the provider id, then test with one short line before producing everything.

NinoCut stores AI provider config in `ai-providers.json` in the NinoCut install root:

- Windows: `%LOCALAPPDATA%\NinoCut\ai-providers.json`
- macOS: `~/Library/Application Support/NinoCut/ai-providers.json`
- Linux: `$XDG_DATA_HOME/NinoCut/ai-providers.json` (or `~/.local/share/NinoCut/ai-providers.json`)

Schema:

```json
{
  "schema": "ninocut.ai/v1",
  "providers": [
    {
      "id": "local-kitten",
      "kind": "tts",
      "model": "kitten-tts-nano-0.8",
      "endpoint": "",
      "runtime": "bundled",
      "language": "en",
      "timeout_ms": 60000
    }
  ]
}
```

Keep `id` to letters, digits, `.`, `_`, `-`. Add a new provider entry next to existing ones; never delete the user's other providers. Treat `ai-providers.json` as sensitive — it can contain API keys.

## 3. Choose the TTS route

### A. Local bundled TTS — preferred when it fits

NinoCut can run small local ONNX models itself, with no account and no data leaving the machine. Curated TTS presets:

| Preset id | Model | Size | Notes |
| --- | --- | --- | --- |
| `kitten-tts-nano-0.8` | Kitten TTS Nano 0.8 | ~57 MiB | Eight voices, very light. First choice on modest machines. |
| `kokoro-82m` | Kokoro 82M | ~311 MiB | Compact, natural default English voice. Needs a bit more CPU/RAM. |

Both are **English** presets. Use them when the script is English and the machine handles a small ONNX model. Steps:

1. Install the model files (the CLI downloads, verifies SHA-256 and writes a `model.json`; add `--endpoint <url>` only if the user needs a HuggingFace mirror):

   ```
   <binary> ai models install-preset kitten-tts-nano-0.8 --json
   ```
   (use `kokoro-82m` for the higher-quality default voice; model storage defaults to the install root's `models` folder, or `NINOCUT_MODELS_DIR`).
2. Register the bundled provider in `ai-providers.json` (`"runtime": "bundled"`, `"model": "<preset id>"`, empty `endpoint`, **no** `api_key`, **no** `command`).
3. Test a short line and check the result is non-empty audio with a sensible duration:

   ```
   <binary> ai tts --provider local-kitten --text "One flow. One video. Done." --output "<project folder>\voice\test.wav" --json
   ```
4. If the model download fails (offline, blocked), fall back to route C or D — don't retry in a loop.

### B. Cloud with ElevenLabs or Fish Audio

Choose this when:

- **the PC is weak** and voice-over is still expected (don't melt the machine with local inference — ask for a cloud key),
- the lines are **not English** or need multilingual voices,
- the user expects a **premium, natural, expressive** voice,
- local model installation is blocked or unwanted,
- the user already has an ElevenLabs or Fish Audio account.

How to proceed:

1. Explain briefly and ask the user for an **ElevenLabs or Fish Audio account/API key** (and which voice they want, if they care). Never invent a key, never guess one from memory, never ask for their account password. Do not proceed with cloud TTS until the user provides the key.
2. Never print the key, never write it into the skill, repo, project files, brief, chat context or logs, and never paste it into a command line shown in chat. Keep it in an environment variable for the session (e.g. `ELEVENLABS_API_KEY` or `FISH_AUDIO_API_KEY`) or in the user's own secure store; NinoCut's provider entries reference only the adapter, not the key.
3. NinoCut's generic **HTTP** provider speaks a fixed contract — `POST <endpoint>` with JSON `{ "text", "model", "language", "voice" }`, `Authorization: Bearer <api_key>`, accepting audio bytes or `{ "audio_base64": ... }`. ElevenLabs and Fish Audio have their own request shapes, so do **not** point the HTTP provider straight at their API. Use a **command provider**: a tiny adapter script that calls the vendor API and writes the audio to the file path NinoCut passes in.
4. Look up the vendor's current API endpoint, model id, voice id format and request body in their official docs before writing the adapter (web access is allowed; APIs change). Do not guess request fields.
5. Put the adapter script in the project or plugin state folder, e.g. `<project folder>/tools/tts-elevenlabs.mjs`, reading the key from the environment variable. Register a command provider in `ai-providers.json`:

   ```json
   {
     "id": "elevenlabs",
     "kind": "tts",
     "model": "<the vendor model id>",
     "endpoint": "",
     "voice": "<the chosen voice id>",
     "command": ["node", "<absolute path>/tools/tts-elevenlabs.mjs", "--text", "{text}", "--voice", "{voice}", "--output", "{output}"],
     "timeout_ms": 120000
   }
   ```

   Command-provider placeholders: `{text}`, `{model}`, `{language}`, `{voice}`, `{output}`. The request text is also passed on stdin. NinoCut reads audio from the `{output}` file if it exists, otherwise from stdout.
6. Test one line with `<binary> ai tts --provider elevenlabs --text "..." --output "<project folder>\voice\test.wav" --json` with the env var set. Verify duration/format with `<binary> audio analyze` (or the upstream `visual-inspection` skill). You cannot listen — tell the user the sample is ready and let them confirm the voice before generating the full script.
7. When done, remind the user where the key is stored and that they can rotate/remove it any time. If they asked you not to persist the key at all, use it only from the environment for this session.

### C. Other local / third-party TTS via the command bridge

If the user already has a TTS tool they like (a local CLI, another provider's SDK, a CLI that uses web TTS voices), wrap it with a command provider exactly like route B step 5. No NinoCut-specific code is needed: the command receives `{text}`, `{voice}`, `{language}`, `{output}` and must write audio to `{output}` (or stdout). This also works offline if the tool is local.

### D. No TTS available

If no route works (no key from the user, no local model, no tool), do not fake it. Tell the user what you need, and offer to continue with on-screen text and music/SFX for now so the video is still complete.

## 4. Producing the voice track

1. **Script**: write (or take) the voice lines, one thought per line/sentence. Confirm the wording with the user before synthesizing. Keep it natural for speech: short sentences, no markdown, no emoji, numbers written as spoken where needed.
2. **Generate per line**: separate files (`voice-01.wav`, `voice-02.wav`, …) make timing and re-rolls easy. Regenerate only the line that needs fixing (pronunciation, pacing, emphasis).
3. **Import**: copy each file into the project and `asset import` it. Keep the original line text alongside (e.g. in `voice/script.md`) so later edits stay traceable.
4. **Measure**: get real durations from the generated files (`audio analyze` or probe). Update the beat sheet: voice timing drives the visual pacing.
5. **Lay out** on the timeline's voice track in order, with short natural pauses. Avoid overlaps and gaps that stall the One-Shot flow.
6. **Duck the music** under the voice (lower gain or animated gain envelope) and bring it back up for the final line/outro.
7. **Check**: run timeline/audio stats from the upstream `visual-inspection` skill (voice clips present and positioned, levels sane, no clipping), then render a preview and report what was verified. Ask the user to listen to the voice track if quality is subjective.

## 5. Quick decision guide

| Situation | Route |
| --- | --- |
| Existing configured provider | Use it (test first) |
| English lines, normal or modest machine, no account | A: bundled `kitten-tts-nano-0.8` (or `kokoro-82m`) |
| Weak PC + voice-over expected | B: ask for ElevenLabs or Fish Audio key |
| Non-English or premium voice | B: ask for ElevenLabs or Fish Audio key |
| User has their own TTS tool | C: command bridge |
| No voice needed / works without narration | Skip voice; use text + music/SFX |
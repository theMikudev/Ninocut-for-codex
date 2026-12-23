# Privacy

NinoCut for Codex is a desktop plugin that runs a local stdio MCP server on
your machine (`node plugins/ninocut/dist/server.js`). This page explains what
it reads, stores and sends.

## What the plugin reads

- **NinoCut projects you open or create**: `project.json`, project assets and
  the CLI's JSON responses, read through the NinoCut CLI installed on your
  machine. Preview PNGs are written to `<project folder>/.ninocut/codex-panel/`.
- **NinoCut's AI provider configuration**: `<NinoCut install root>/ai-providers.json`
  is summarised for `ninocut.status` (`id`, `kind`, `model`, `mode`, `language`,
  `voice`, and whether an API key is present). **API keys are never printed,
  returned or logged by the plugin.**
- **Your plugin state folder** (see below) for configuration, cached metadata
  and refreshed NinoCut skills.

## What the plugin stores locally

Default state folder:

| OS | Path |
| --- | --- |
| Windows | `%LOCALAPPDATA%\NinoCut\codex-plugin` |
| macOS | `~/Library/Application Support/NinoCut/codex-plugin` |
| Linux | `$XDG_DATA_HOME/NinoCut/codex-plugin` or `~/.local/share/NinoCut/codex-plugin` |

Override it with `NINOCUT_CODEX_STATE_DIR`. It contains:

- `config.json` — optional pinned `binaryPath`
- `state.json` — active project path, recent projects, last update/plugin check timestamps (used to throttle checks)
- `skills/` — the NinoCut skills downloaded from the NinoCut release
- `bin/` — a plugin-managed copy of the NinoCut CLI if no system installation exists
- `downloads/` — temporary downloads used during setup

Preview frames are cached inside the project at `.ninocut/codex-panel/` and
pruned to the 24 most recent files.

## Network requests

The plugin's server makes network requests only when you or the agent run
`ninocut.setup`, `ninocut.status`, or when setup downloads NinoCut components:

- `api.github.com` to read the latest NinoCut release (`theMikudev/NinoCut`)
- GitHub release asset downloads (`NinoCut-*-skills.zip`, installer archives)

If `GITHUB_TOKEN` or `GH_TOKEN` is set in the environment, it is used as a
Bearer token for GitHub requests (for example to avoid rate limits).

When the agent runs `ninocut.setup`, the NinoCut CLI / installer may contact
GitHub or the configured model hosts to download NinoCut itself, official
effect plugins and (only when explicitly installed) local TTS/STT models.

No telemetry, analytics or usage data is collected by this plugin.

## What is shared with the chat

When you press **Check** in the panel, the plugin app attaches the following to
the active conversation's model context and chat draft through the host app's
MCP Apps / OpenAI extensions APIs:

- the current preview frame image,
- project facts (name, file path, canvas, fps, duration, timeline facts,
  validation summary),
- the elements or clips you selected (ids, names, kinds, bounds/timing),
- the instruction you typed.

Nothing is sent anywhere else by the plugin; the host app handles the
conversation according to its own privacy policy.

## API keys and third-party services

If you choose to use a cloud TTS provider such as ElevenLabs or Fish Audio,
you provide the credentials and they are stored/used as you direct (for
example an environment variable for an adapter script, or NinoCut's own
`ai-providers.json`). The bundled skill instructs the agent never to print
keys into chat, logs, the repository or project files. Your use of those
services is governed by their own terms and privacy policies.

## Removing your data

Delete the plugin state folder listed above, plus any `.ninocut/codex-panel/`
folders inside your projects. Uninstalling the plugin removes nothing outside
the plugin itself unless you delete those folders.
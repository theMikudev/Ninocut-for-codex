/**
 * Shared constants for the NinoCut plugin server and panel app.
 * Keep PLUGIN_VERSION in sync with plugins/ninocut/plugin.json (asserted by tests).
 */
export const PLUGIN_NAME = "ninocut";
export const PLUGIN_VERSION = "0.1.0";
export const PLUGIN_DISPLAY_NAME = "NinoCut";
export const PANEL_URI = "ui://ninocut/panel";
export const PANEL_SCHEMA = "ninocut.codex.panel/v1";
/** Schema of the structured context shared through ui/update-model-context. */
export const CONTEXT_SCHEMA = "ninocut.codex.context/v1";
export const STATE_SCHEMA = "ninocut.codex.state/v1";
export const NINOCUT_REPOSITORY = "theMikudev/NinoCut";
export const NINOCUT_GITHUB_API = "https://api.github.com";
export const SESSION_PREFIX = "codex-";

/**
 * Stdio MCP server entrypoint for the NinoCut Codex plugin.
 *
 * The bundled server lives at plugins/ninocut/dist/server.js together with
 * app.html, icon.svg and icon-dark.svg, so no node_modules are needed at runtime.
 */
import { readFile } from "node:fs/promises";
import { McpServer, type Icon } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { PLUGIN_DISPLAY_NAME, PLUGIN_NAME, PLUGIN_VERSION } from "../shared/constants.ts";
import { NinocutService } from "./service.ts";
import { registerNinocutTools } from "./tools.ts";

function svgDataUri(svg: string): string {
  return "data:image/svg+xml," + encodeURIComponent(svg);
}

async function loadIcons(): Promise<Icon[]> {
  const icons: Icon[] = [];
  for (const [file, theme] of [
    ["icon.svg", "light"],
    ["icon-dark.svg", "dark"],
  ] as const) {
    try {
      const svg = await readFile(new URL("./" + file, import.meta.url), "utf8");
      icons.push({ src: svgDataUri(svg), mimeType: "image/svg+xml", sizes: ["any"], theme });
    } catch (error) {
      // Icons are optional; the server still works without them.
      console.error("[ninocut] could not load " + file + ": " + (error instanceof Error ? error.message : String(error)));
    }
  }
  return icons;
}

async function main(): Promise<void> {
  const html = await readFile(new URL("./app.html", import.meta.url), "utf8");
  const icons = await loadIcons();
  let service: NinocutService | null = null;

  const handle = serveStdio(
    () => {
      service = new NinocutService();
      const server = new McpServer({
        name: PLUGIN_NAME,
        title: PLUGIN_DISPLAY_NAME,
        version: PLUGIN_VERSION,
        icons,
      });
      registerNinocutTools(server, service, { html, icons });
      return server;
    },
    {
      onerror: (error) => {
        console.error("[ninocut] transport error: " + error.message);
      },
    },
  );

  let stopping = false;
  const shutdown = async (code: number) => {
    if (stopping) return;
    stopping = true;
    try {
      await handle.close();
    } catch {
      // Transport may already be closed.
    }
    try {
      await service?.stop();
    } catch {
      // Shutdown is best effort.
    }
    process.exit(code);
  };
  process.once("SIGINT", () => void shutdown(0));
  process.once("SIGTERM", () => void shutdown(0));
  process.once("SIGHUP", () => void shutdown(0));
  // When the host closes stdin the transport closes and the event loop drains.
  // Stop sessions this server started before the process exits.
  process.once("beforeExit", () => {
    void (async () => {
      try {
        await service?.stop();
      } finally {
        process.exit(0);
      }
    })();
  });
  process.on("uncaughtException", (error) => {
    console.error("[ninocut] uncaught exception: " + (error?.stack || String(error)));
  });
  process.on("unhandledRejection", (reason) => {
    console.error("[ninocut] unhandled rejection: " + (reason instanceof Error ? reason.stack || reason.message : String(reason)));
  });
}

main().catch((error) => {
  console.error("[ninocut] failed to start: " + (error instanceof Error ? error.stack || error.message : String(error)));
  process.exit(1);
});

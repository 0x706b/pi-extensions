import {
  SessionManager,
  type ExtensionAPI,
  type ExtensionCommandContext,
  type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { SessionBrowserOverlay, type SessionBrowserResult } from "./browser-overlay.ts";
import { SessionPreviewLoader } from "./preview.ts";

const OVERLAY_OPTIONS = {
  overlay: true,
  overlayOptions: {
    width: "90%",
    minWidth: 40,
    maxHeight: "85%",
    anchor: "center",
  },
} as const;

export default function sessionBrowserExtension(pi: ExtensionAPI): void {
  let isOpen = false;
  const previewLoader = new SessionPreviewLoader();

  pi.registerCommand("sessions", {
    description: "Browse, preview, and switch between saved sessions",
    handler: async (args: string, ctx: ExtensionCommandContext) => {
      if (ctx.mode !== "tui") {
        ctx.ui.notify("Session browser requires Pi interactive terminal mode.", "warning");
        return;
      }
      if (isOpen) {
        return;
      }

      isOpen = true;
      let result: SessionBrowserResult | undefined;
      try {
        result = await ctx.ui.custom<SessionBrowserResult>(
          (tui, theme, _keybindings, done) =>
            new SessionBrowserOverlay(tui, theme, done, {
              initialQuery: args.trim(),
              currentSessionPath: ctx.sessionManager.getSessionFile(),
              loadCurrent: (onProgress, signal) =>
                SessionManager.list(ctx.cwd, ctx.sessionManager.getSessionDir(), onProgress, signal),
              loadAll: (onProgress, signal) => SessionManager.listAll(onProgress, signal),
              previewLoader,
            }),
          OVERLAY_OPTIONS,
        );
      } finally {
        isOpen = false;
      }

      if (result?.action === "switch") {
        await ctx.switchSession(result.path);
      }
    },
  });

  pi.registerShortcut("alt+s", {
    description: "Open session browser",
    handler: (ctx: ExtensionContext) => {
      if (ctx.mode !== "tui") {
        ctx.ui.notify("Session browser requires Pi interactive terminal mode.", "warning");
        return;
      }
      if (isOpen) {
        return;
      }
      pi.sendUserMessage("/sessions", { expandPromptTemplates: true });
    },
  });
}

import {
  copyToClipboard,
  getAgentDir,
  type ExtensionAPI,
  type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { ContextUsageCache } from "./context-usage.ts";
import { parseSidebarPercent, parseSidebarWidthArg, type SidebarStyle } from "./layout.ts";
import { branchPerf } from "./perf-stats.ts";
import { Sidebar } from "./sidebar.ts";
import {
  commandResources,
  parseSidebarFolds,
  record,
  sidebarMessageCounts,
  sidebarUsage,
  SidebarMcpFiles,
  SidebarSkills,
  type SidebarFolds,
  type SidebarResources,
} from "./sidebar-data.ts";
import { inspectSidebarText } from "./sidebar-inspector.ts";
import { TokenRateTracker, estimateAssistantTokens } from "./token-rate.ts";

const WIDGET = "pi-sidebar-host";
const SETTINGS = "pi-sidebar-settings";
const USAGE =
  "Usage: /sidebar [on|off|width <default|narrow|medium|wide|0-80%>|style <default|compact>|tokens <on|off>|fold <mcp|skills|prompts>|usage|mcp|skills|prompts]";

type Preferences = {
  hidden: boolean;
  width?: number;
  style: SidebarStyle;
  tokenDetails: boolean;
  folds: SidebarFolds;
};
const defaults = (): Preferences => ({
  hidden: false,
  style: "default",
  tokenDetails: false,
  folds: parseSidebarFolds(undefined),
});

export default function sidebarExtension(pi: ExtensionAPI): void {
  const sidebar = new Sidebar();
  const skills = new SidebarSkills();
  const mcpFiles = new SidebarMcpFiles();
  const contextUsage = new ContextUsageCache();
  const rate = new TokenRateTracker();
  let preferences = defaults();
  let currentContext: ExtensionContext | undefined;
  let clock: ReturnType<typeof setInterval> | undefined;
  let startedAt = Date.now();
  let turnStartedAt: number | undefined;
  let lastTurnMs: number | null = null;
  let inspection: object | undefined;
  let resources: SidebarResources = { skills: [], commands: [], prompts: [], mcp: [] };
  let facts:
    | {
        leaf: string | null;
        counts: ReturnType<typeof sidebarMessageCounts>;
        usage: ReturnType<typeof sidebarUsage>;
        perf: ReturnType<typeof branchPerf>;
      }
    | undefined;

  function stop(): void {
    clearInterval(clock);
    clock = undefined;
    currentContext = undefined;
    inspection = undefined;
    sidebar.dispose();
    rate.dispose();
  }

  function live(): ExtensionContext | undefined {
    try {
      if (currentContext?.mode === "tui") {
        return currentContext;
      }
    } catch {
      // A session switch invalidates captured contexts before old callbacks finish.
      stop();
    }
    return undefined;
  }

  function applyPreferences(): void {
    sidebar.setHidden(preferences.hidden);
    sidebar.setPreferredWidth(preferences.width);
    sidebar.setStyle(preferences.style);
    sidebar.setTokenDetails(preferences.tokenDetails);
    sidebar.setFolds(preferences.folds);
  }

  function save(): void {
    pi.appendEntry(SETTINGS, { ...preferences, folds: { ...preferences.folds } });
    applyPreferences();
  }

  function refreshResources(ctx: ExtensionContext): void {
    const commands = pi.getCommands();
    skills.discoverCommands(commands);
    resources = {
      ...commandResources(commands),
      skills: skills.snapshot(),
      ...mcpFiles.snapshot(getAgentDir(), ctx.cwd, ctx.isProjectTrusted(), pi.getMcpServers()),
    };
    sidebar.setResources(resources);
  }

  function sync(ctx: ExtensionContext): void {
    if (ctx.mode !== "tui") {
      return;
    }
    currentContext = ctx;
    const leaf = ctx.sessionManager.getLeafId();
    if (!facts || facts.leaf !== leaf) {
      const entries = ctx.sessionManager.getBranch();
      facts = {
        leaf,
        counts: sidebarMessageCounts(entries),
        usage: sidebarUsage(entries),
        perf: branchPerf(entries),
      };
    }
    const tokensPerSecond = rate.rate();
    sidebar.setSession({
      id: ctx.sessionManager.getSessionId(),
      name: ctx.sessionManager.getSessionName(),
      pid: process.pid,
      cwd: ctx.cwd,
      model: ctx.model?.id ?? "no model",
      thinking: ctx.thinkingLevel ?? "—",
      usingOAuth: ctx.model ? ctx.modelRegistry.isUsingOAuth(ctx.model) : undefined,
      ...contextUsage.get(ctx),
      rate: tokensPerSecond > 0 ? tokensPerSecond : null,
      startedAt,
      lastTurnMs,
      turnStartedAt: turnStartedAt ?? null,
      working: !ctx.isIdle(),
      ...facts.counts,
      usage: facts.usage,
      perf: facts.perf,
    });
  }

  async function inspect(ctx: ExtensionContext, title: string, text: string): Promise<void> {
    if (inspection) {
      return;
    }
    const owner = {};
    inspection = owner;
    try {
      await inspectSidebarText(ctx, title, text);
    } catch {
      if (inspection === owner) {
        live()?.ui.notify("Sidebar details unavailable", "warning");
      }
    } finally {
      if (inspection === owner) {
        inspection = undefined;
      }
    }
  }

  function mount(ctx: ExtensionContext): void {
    ctx.ui.setWidget(WIDGET, undefined);
    currentContext = ctx;
    sidebar.setThemeProvider(() => live()?.ui.theme);
    sidebar.setActions({
      copy(text) {
        void copyToClipboard(text).catch(() => live()?.ui.notify("Could not copy sidebar text", "warning"));
      },
      inspect(title, text) {
        const ctx = live();
        if (ctx) {
          void inspect(ctx, title, text);
        }
      },
      persistWidth(width) {
        preferences.width = width;
        save();
      },
      persistFold(section, expanded) {
        preferences.folds[section] = expanded;
        save();
        return preferences.folds;
      },
    });
    applyPreferences();
    // A zero-row widget borrows Pi's TUI without replacing its editor or footer.
    ctx.ui.setWidget(
      WIDGET,
      (tui, theme) => {
        sidebar.attach(tui, theme);
        return { render: () => [], invalidate: () => sidebar.invalidate(), dispose: stop };
      },
      { placement: "belowEditor" },
    );
    refreshResources(ctx);
    sync(ctx);
    if (sidebar.splitActive) {
      clock = setInterval(() => {
        const ctx = live();
        if (ctx) {
          sync(ctx);
        }
      }, 1000);
      clock.unref();
    }
  }

  pi.on("session_start", (_event, ctx) => {
    stop();
    if (ctx.mode !== "tui") {
      return;
    }
    preferences = defaults();
    for (const entry of ctx.sessionManager.getEntries()) {
      if (entry.type !== "custom" || entry.customType !== SETTINGS) {
        continue;
      }
      const data = record(entry.data);
      if (data) {
        preferences = {
          hidden: data.hidden === true,
          width: parseSidebarPercent(data.width),
          style: data.style === "compact" ? "compact" : "default",
          tokenDetails: data.tokenDetails === true,
          folds: parseSidebarFolds(data.folds),
        };
      }
    }
    facts = undefined;
    contextUsage.reset();
    mcpFiles.clear();
    rate.dispose();
    startedAt = Date.now();
    turnStartedAt = undefined;
    lastTurnMs = null;
    skills.reset(pi.getCommands());
    skills.restore(ctx.sessionManager.getBranch(), ctx.cwd);
    mount(ctx);
  });
  pi.on("session_shutdown", stop);
  pi.on("agent_start", (_event, ctx) => {
    turnStartedAt = Date.now();
    sync(ctx);
  });
  pi.on("agent_end", (_event, ctx) => {
    if (turnStartedAt !== undefined) {
      lastTurnMs = Math.max(0, Date.now() - turnStartedAt);
      turnStartedAt = undefined;
    }
    sync(ctx);
  });
  pi.on("message_start", (event, ctx) => {
    if (ctx.mode === "tui" && event.message.role === "assistant") {
      rate.startMessage();
      sync(ctx);
    }
  });
  pi.on("message_update", (event, ctx) => {
    if (ctx.mode === "tui" && event.message.role === "assistant") {
      rate.observePartial(estimateAssistantTokens(event.message));
    }
  });
  pi.on("message_end", (event, ctx) => {
    if (ctx.mode !== "tui") {
      return;
    }
    if (event.message.role === "assistant") {
      rate.endMessage();
    } else if (event.message.role === "toolResult") {
      skills.observeNested(event.message.nestedCalls?.calls ?? [], ctx.cwd);
    }
    refreshResources(ctx);
  });
  pi.on("before_agent_start", (event, ctx) => {
    if (ctx.mode !== "tui") {
      return;
    }
    skills.discover(event.systemPromptOptions.skills);
    if (event.messageType === "user") {
      skills.observePrompt(event.prompt);
    }
    refreshResources(ctx);
    sync(ctx);
  });
  pi.on("tool_execution_start", (event, ctx) => {
    if (ctx.mode === "tui") {
      sidebar.mcpCallStarted(event.toolCallId, event.toolName, () => pi.getAllTools());
      skills.readStart(event.toolCallId, event.toolName, event.args, ctx.cwd);
      sync(ctx);
    }
  });
  pi.on("tool_execution_end", (event, ctx) => {
    if (ctx.mode === "tui") {
      sidebar.mcpCallEnded(event, ctx.signal?.aborted === true);
      skills.readEnd(event.toolCallId, event.isError);
      refreshResources(ctx);
    }
  });
  pi.on("session_tree", (_event, ctx) => {
    if (ctx.mode === "tui") {
      facts = undefined;
      contextUsage.reset();
      skills.restore(ctx.sessionManager.getBranch(), ctx.cwd);
      refreshResources(ctx);
      sync(ctx);
    }
  });
  pi.on("session_compact", (_event, ctx) => {
    contextUsage.reset();
    sync(ctx);
  });
  pi.on("model_select", (_event, ctx) => sync(ctx));
  pi.on("thinking_level_select", (_event, ctx) => sync(ctx));
  pi.on("session_info_changed", (_event, ctx) => sync(ctx));
  pi.on("turn_end", (_event, ctx) => sync(ctx));
  pi.on("agent_settled", (_event, ctx) => {
    if (ctx.mode === "tui") {
      refreshResources(ctx);
      sync(ctx);
    }
  });
  pi.on("resources_discover", () => {
    queueMicrotask(() => {
      const ctx = live();
      if (ctx) {
        refreshResources(ctx);
      }
    });
  });
  pi.registerCommand("sidebar", {
    description: "Toggle the Slate sidebar or inspect its session and resources",
    handler: async (args, ctx) => {
      if (ctx.mode !== "tui") {
        ctx.ui.notify("Sidebar requires terminal mode", "warning");
        return;
      }
      const [action = "", value, ...extra] = args.trim().toLowerCase().split(/\s+/);
      if (extra.length) {
        ctx.ui.notify(USAGE, "error");
        return;
      }
      if ((action === "" || action === "on" || action === "off") && value === undefined) {
        preferences.hidden = action === "" ? !preferences.hidden : action === "off";
        if (!preferences.hidden && !sidebar.splitActive) {
          mount(ctx);
        }
        save();
        sync(ctx);
        if (!preferences.hidden && !sidebar.splitActive) {
          ctx.ui.notify(
            "Sidebar requires Pi fullscreen mode. Enable it in /settings, then run /sidebar on.",
            "warning",
          );
        }
        return;
      }
      if (action === "width" && value !== undefined) {
        const parsed = parseSidebarWidthArg(value);
        if (parsed.ok) {
          preferences.width = parsed.percent;
          save();
          return;
        }
      } else if (action === "style" && (value === "default" || value === "compact")) {
        preferences.style = value;
        save();
        return;
      } else if (action === "tokens" && (value === "on" || value === "off")) {
        preferences.tokenDetails = value === "on";
        save();
        return;
      } else if (action === "fold" && (value === "mcp" || value === "skills" || value === "prompts")) {
        sidebar.toggleSection(value);
        return;
      } else if (action === "usage" && value === undefined) {
        sync(ctx);
        await inspect(ctx, "Branch usage", sidebar.sessionDetails());
        return;
      } else if ((action === "mcp" || action === "skills" || action === "prompts") && value === undefined) {
        refreshResources(ctx);
        const items = resources[action];
        if (!items.length) {
          ctx.ui.notify(resources.mcpError && action === "mcp" ? resources.mcpError : `No ${action} available`, "info");
          return;
        }
        const sessionId = ctx.sessionManager.getSessionId();
        const selected = await ctx.ui.select(
          `Sidebar ${action}`,
          items.map((item) => item.name),
        );
        const item = items.find((item) => item.name === selected);
        const active = live();
        if (item && active?.sessionManager.getSessionId() === sessionId) {
          const text = "enabled" in item ? sidebar.mcpDetails(item) : JSON.stringify(item, null, 2);
          await inspect(active, item.name, text);
        }
        return;
      }
      ctx.ui.notify(USAGE, "error");
    },
  });
}

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import {
  getAgentDir,
  getLanguageFromPath,
  highlightCode,
  type ExtensionAPI,
  type Theme,
  type ToolRenderers,
  type ToolRenderResultOptions,
} from "@earendil-works/pi-coding-agent";
import { Text, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { StickyHeaders } from "./sticky-header.ts";

const actions: Record<string, string> = {
  read: "Read",
  write: "Write",
  edit: "Edit",
  bash: "Run",
  powershell: "Run",
  ctx_execute: "Run",
  grep: "Search",
  find: "Find",
  ls: "List",
  ffgrep: "Search",
  fffind: "Find",
};

type ResultRenderer = NonNullable<ToolRenderers["renderResult"]>;
type RenderContext = Parameters<ResultRenderer>[3];

function plain(value: unknown): string {
  if (typeof value !== "string") {
    return "";
  }

  return stripVTControlCharacters(value)
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "")
    .replace(/\t/g, "  ");
}

function loadOverrideExternal(configPath: string): boolean {
  try {
    const config = JSON.parse(readFileSync(configPath, "utf8"));
    if (typeof config?.overrideExternal !== "boolean") {
      throw new Error(`Expected a boolean overrideExternal setting in ${configPath}`);
    }
    return config.overrideExternal;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw error;
    }
    return false;
  }
}

function callDetail(name: string, args: unknown): string {
  const input = args as Record<string, unknown> | undefined;
  if (name === "ctx_execute") {
    return plain(input?.code);
  }
  if (["grep", "find", "ffgrep", "fffind"].includes(name)) {
    return [plain(input?.pattern), plain(input?.path)].filter(Boolean).join(" in ");
  }
  return plain(input?.command || input?.path || input?.file_path || input?.pattern);
}

function renderCompactCall(
  name: string,
  args: unknown,
  theme: Theme,
  context: RenderContext,
  stickyHeaders: StickyHeaders,
) {
  let marker = "✓";
  let color: "muted" | "error" | "success" = "success";
  if (context.isPartial) {
    marker = "●";
    color = "muted";
  } else if (context.isError) {
    marker = "×";
    color = "error";
  }

  const action = Object.hasOwn(actions, name) ? actions[name] : plain(name);
  let title = `${theme.fg(color, marker)} ${theme.fg("toolTitle", action)}`;
  const detail = callDetail(name, args);
  const styledDetail = theme.fg("muted", detail);
  let expandedCode: Text | undefined;
  if (context.expanded && name === "ctx_execute" && detail) {
    const inputLanguage = (args as Record<string, unknown> | undefined)?.language;
    const language = typeof inputLanguage === "string" ? inputLanguage : undefined;
    if (language) {
      title += ` ${theme.fg("dim", plain(language).replace(/\n/g, " "))}`;
    }
    expandedCode = new Text(highlightCode(detail, language === "shell" ? "bash" : language).join("\n"), 0, 0);
  }
  const full = `${title}${detail ? ` ${styledDetail}` : ""}`;
  const expandedHeader = context.expanded ? new Text(expandedCode ? title : full, context.outputPad, 0) : undefined;

  const component = {
    render(width: number) {
      const pad = " ".repeat(Math.min(context.outputPad, Math.max(0, width - 1)));
      if (expandedHeader) {
        const divider = pad + theme.fg("dim", "─".repeat(Math.max(0, width - pad.length)));
        const codeLines =
          expandedCode
            ?.render(Math.max(1, width - pad.length * 2 - 2))
            .map((line) => truncateToWidth(pad + theme.fg("dim", "│ ") + line + pad, width)) ?? [];
        return [divider, ...expandedHeader.render(width), ...codeLines];
      }

      const line = pad + full.replace(/\n/g, " ↵ ");
      const lines = [truncateToWidth(line, width)];
      if (visibleWidth(line) > width || detail.includes("\n")) {
        lines.push(
          truncateToWidth(pad + theme.fg("dim", `    ${context.keyHint("app.tools.expand", "to expand")}`), width),
        );
      }
      return lines;
    },
    invalidate() {
      expandedHeader?.invalidate();
      expandedCode?.invalidate();
    },
  };
  if (context.expanded) {
    stickyHeaders.register(component, new Text(full, context.outputPad, 0));
  }
  return component;
}

function getResultContent(result: Parameters<ResultRenderer>[0]) {
  const output = result.content
    .filter((part) => part.type === "text")
    .map((part) => plain(part.text))
    .join("\n")
    .replace(/\n+$/, "");
  const images = result.content.filter((part) => part.type === "image").length;
  const details = result.details;
  const truncated = details?.truncation?.truncated;
  let notice = "";
  if (truncated) {
    notice = "Tool output truncated";
    if (details.fullOutputPath) {
      notice += ` · ${plain(details.fullOutputPath)}`;
    }
  }
  const imageWarning = details?.imageUnsupportedByModel
    ? `${plain(details.imageUnsupportedByModel)} does not support images; it saw a placeholder instead`
    : "";
  const diff = typeof details?.diff === "string" ? plain(details.diff) : "";
  const lines = output ? output.split("\n") : [];

  return { output, images, truncated, notice, imageWarning, diff, lines };
}

function getResultPreview(
  content: ReturnType<typeof getResultContent>,
  readSummary: boolean,
  options: ToolRenderResultOptions,
  context: RenderContext,
): string[] {
  const { lines, images, diff } = content;
  if (diff && !context.isError) {
    return ["Changes applied"];
  }
  if (readSummary) {
    return [`${lines.length} lines returned${images ? ` · ${images} image(s)` : ""}`];
  }
  if (lines.length) {
    return lines.slice(0, 3);
  }
  if (options.isPartial) {
    return ["Running…"];
  }
  if (context.isError) {
    return ["Tool failed"];
  }
  if (images) {
    return [`${images} image(s)`];
  }
  return ["Done"];
}

function renderResultPreview(
  content: ReturnType<typeof getResultContent>,
  readSummary: boolean,
  options: ToolRenderResultOptions,
  theme: Theme,
  context: RenderContext,
) {
  const { output, diff, notice, imageWarning, lines, truncated } = content;
  const preview = getResultPreview(content, readSummary, options, context);
  const hasDetails = Boolean(output || diff || notice || imageWarning);

  return {
    render(width: number) {
      const pad = " ".repeat(Math.min(context.outputPad, Math.max(0, width - 1)));
      const color = context.isError ? "error" : "muted";
      const rendered = preview.map((line, i) =>
        truncateToWidth(pad + theme.fg(color, `${i ? "    " : "  └ "}${line}`), width),
      );
      const clipped = preview.some((line, i) => visibleWidth(pad + `${i ? "    " : "  └ "}${line}`) > width);
      if (notice) {
        rendered.push(truncateToWidth(pad + theme.fg("warning", `    ${notice}`), width));
      }
      if (imageWarning) {
        rendered.push(truncateToWidth(pad + theme.fg("warning", `    ${imageWarning}`), width));
      }
      const needsExpansion = readSummary || diff || clipped || lines.length > preview.length || truncated;
      if (hasDetails && needsExpansion) {
        rendered.push(
          truncateToWidth(pad + theme.fg("dim", `    ${context.keyHint("app.tools.expand", "to expand")}`), width),
        );
      }
      return rendered;
    },
    invalidate() {},
  };
}

function createResultRenderer(
  name: string,
  action: string | undefined,
  original: ToolRenderers | undefined,
): ResultRenderer {
  return (result, options, theme, context) => {
    if (options.expanded && action && name !== "write" && original?.renderResult) {
      // Keep the original renderer's component cache separate from our collapsed component.
      const state = (context.state.compactExpanded ??= { state: {}, component: undefined });
      const component = original.renderResult(result, options, theme, {
        ...context,
        state: state.state,
        lastComponent: state.component,
      });
      state.component = component;
      return component;
    }

    // Write returns a status message; the written source is only in its arguments.
    const input = context.args as Record<string, unknown> | undefined;
    const writeContent = name === "write" && !context.isError ? input?.content : undefined;
    const content = getResultContent(
      typeof writeContent === "string" && writeContent
        ? { ...result, content: [{ type: "text", text: writeContent }] }
        : result,
    );
    const path = input?.path || input?.file_path;
    const language =
      typeof writeContent === "string" && typeof path === "string" ? getLanguageFromPath(path) : undefined;
    if (language && content.output && writeContent) {
      content.lines = highlightCode(content.output, language);
      content.output = content.lines.join("\n");
    }
    if (options.expanded) {
      const { diff, output, images, notice, imageWarning } = content;
      return new Text(
        [diff || output, images ? `${images} image(s)` : "", notice, imageWarning].filter(Boolean).join("\n"),
        context.outputPad,
        0,
      );
    }

    const readSummary = name === "read" && !context.isError && !options.isPartial;
    return renderResultPreview(content, readSummary, options, theme, context);
  };
}

export default function (pi: ExtensionAPI) {
  const configPath = join(getAgentDir(), "extensions", "compact-tools", "config.json");
  let overrideExternal = loadOverrideExternal(configPath);
  const stickyHeaders = new StickyHeaders();

  pi.on("session_start", (_event, ctx) => {
    if (ctx.mode !== "tui") {
      return;
    }
    ctx.ui.setWidget(
      "compact-tools-sticky-header",
      (tui) => {
        const mount = () =>
          stickyHeaders.mount(tui, () => {
            ctx.ui.notify("Sticky tool headers are unavailable with this Pi renderer.", "warning");
          });
        mount();
        return {
          render() {
            mount();
            return [];
          },
          invalidate() {},
          dispose: () => stickyHeaders.dispose(),
        };
      },
      { placement: "belowEditor" },
    );
  });
  pi.on("session_shutdown", () => stickyHeaders.dispose());

  pi.registerCommand("compact-tools", {
    description: "Configure compact tool rendering",
    handler: async (_args, ctx) => {
      if (ctx.mode !== "tui") {
        ctx.ui.notify("/compact-tools requires TUI mode", "error");
        return;
      }

      const preserve = "Preserve external renderers";
      const override = "Override external renderers (text only)";
      const choice = await ctx.ui.select(
        `External tool rendering (currently ${overrideExternal ? "overridden" : "preserved"})`,
        [preserve, override],
      );
      if (choice === undefined) {
        return;
      }

      const enabled = choice === override;
      if (enabled === overrideExternal) {
        return;
      }

      try {
        mkdirSync(dirname(configPath), { recursive: true });
        const temporaryPath = `${configPath}.${process.pid}.tmp`;
        writeFileSync(temporaryPath, `${JSON.stringify({ overrideExternal: enabled }, null, 2)}\n`, {
          mode: 0o600,
        });
        renameSync(temporaryPath, configPath);
      } catch (error) {
        ctx.ui.notify(`Could not save compact tool settings: ${String(error)}`, "error");
        return;
      }

      overrideExternal = enabled;
      await ctx.reload();
    },
  });

  pi.registerToolRenderer((name, next): ToolRenderers | undefined => {
    const original = next();
    const action = Object.hasOwn(actions, name) ? actions[name] : undefined;
    if (!action && original && !overrideExternal) {
      return original;
    }

    return {
      renderShell: "self",
      renderCall(args, theme, context) {
        return renderCompactCall(name, args, theme, context, stickyHeaders);
      },
      renderResult: createResultRenderer(name, action, original),
    };
  });
}

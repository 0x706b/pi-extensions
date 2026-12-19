import { createRequire } from "node:module";
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { stripVTControlCharacters } from "node:util";

const markdownTokens = {
  heading: "mdHeading",
  link: "mdLink",
  linkUrl: "mdLinkUrl",
  code: "mdCode",
  codeBlock: "mdCodeBlock",
  codeBlockBorder: "mdCodeBlockBorder",
  quote: "mdQuote",
  quoteBorder: "mdQuoteBorder",
  hr: "mdHr",
  listBullet: "mdListBullet",
};
const colorTokens = [
  "toolTitle",
  "dim",
  "muted",
  "accent",
  "success",
  "warning",
  "error",
  ...Object.values(markdownTokens),
];
const sgr = /^(?:\x1b\[[\d;]*m)*$/;

export function readoutPalette(theme) {
  if (!theme?.getFgAnsi) return;
  return Object.fromEntries(colorTokens.map((token) => [token, theme.getFgAnsi(token)]));
}

export function terminalText(text) {
  return stripVTControlCharacters(String(text ?? ""))
    .replace(/\r\n/g, "\n")
    .replace(/\t/g, "    ")
    .replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f\p{Bidi_Control}]/gu, "");
}

export async function loadTui(piEntry) {
  if (!piEntry) return;
  try {
    const resolveFromPi = createRequire(realpathSync(piEntry));
    return await import(pathToFileURL(resolveFromPi.resolve("@earendil-works/pi-tui")).href);
  } catch {
    /* Pi embedded without a CLI still gets the plain transcript. */
  }
}

const stateStyle = {
  queued: ["◌", "muted"],
  pending: ["◌", "muted"],
  running: ["●", "accent"],
  complete: ["✓", "success"],
  completed: ["✓", "success"],
  failed: ["✗", "error"],
  rejected: ["✗", "error"],
  partial: ["!", "warning"],
  stopped: ["■", "warning"],
  paused: ["■", "warning"],
  skipped: ["–", "muted"],
};

function usage(step) {
  const facts = [];
  const tokens = step.tokens?.total;
  if (Number.isFinite(step.toolCount)) facts.push(`${step.toolCount} ${step.toolCount === 1 ? "tool" : "tools"}`);
  if (Number.isFinite(tokens)) facts.push(`${tokens < 1000 ? tokens : `${+(tokens / 1000).toFixed(1)}k`} tok`);
  if (Number.isFinite(step.durationMs)) facts.push(`${+(step.durationMs / 1000).toFixed(1)}s`);
  return facts.join(", ");
}

export function createReadout({ out, tui, palette = {}, color = out.isTTY && !process.env.NO_COLOR }) {
  const style = (open, close) => (value) => (color ? `${open}${value}${close}` : value);
  const fg = (token, value) => {
    const code = palette?.[token];
    return typeof code === "string" && code && sgr.test(code) ? style(code, "\x1b[39;22m")(value) : value;
  };
  const bold = style("\x1b[1m", "\x1b[22m");
  const mdTheme = {
    ...Object.fromEntries(Object.entries(markdownTokens).map(([key, token]) => [key, (text) => fg(token, text)])),
    bold,
    italic: style("\x1b[3m", "\x1b[23m"),
    strikethrough: style("\x1b[9m", "\x1b[29m"),
    underline: style("\x1b[4m", "\x1b[24m"),
  };
  const width = () => Math.max(1, (out.columns || 80) - 1);
  const plain = (text, indent = 0) => {
    indent = Math.min(indent, width() - 1);
    const wrap = width() - indent;
    const lines = text.split("\n").flatMap((line) => (tui && wrap >= 2 ? tui.wrapTextWithAnsi(line, wrap) : [line]));
    out.write(`${lines.map((line) => `${" ".repeat(indent)}${line}`).join("\n")}\n`);
  };
  const markdown = (text, indent) => {
    if (!text.trim()) return;
    if (!tui || width() - indent < 10) return plain(text, indent);
    const lines = new tui.Markdown(text, 0, 0, mdTheme).render(width() - indent);
    // Only bridge-generated OSC status messages belong on this read-only terminal.
    const escapeLinks = /\x1b\]8;[^\x1b\x07]*(?:\x1b\\|\x07)/g;
    out.write(`${lines.map((line) => `${" ".repeat(indent)}${line.replace(escapeLinks, "").trimEnd()}`).join("\n")}\n`);
  };
  return {
    line(text, indent = 0, tone = "dim") {
      plain(fg(tone, terminalText(text)), indent);
    },
    header(name, state, step, indent = 0) {
      const [glyph, tone] = Object.hasOwn(stateStyle, state) ? stateStyle[state] : stateStyle.pending;
      const facts = step ? usage(step) : "";
      plain(
        `${fg(tone, glyph)} ${fg("toolTitle", bold(terminalText(name)))} · ${fg(tone, terminalText(state))}${facts ? ` | ${fg("muted", facts)}` : ""}`,
        indent,
      );
    },
    output(text, step, indent, source) {
      text = terminalText(text).replace(/\n$/, "");
      if (!text) return;
      if (source !== "output") return plain(fg(source === "stderr" ? "warning" : "muted", text), indent);
      const tools = new Set([
        "read",
        "bash",
        "edit",
        "write",
        "grep",
        "find",
        "ls",
        "subagent",
        step.currentTool,
        ...(Array.isArray(step.recentTools) ? step.recentTools.map((tool) => tool?.tool) : []),
      ]);
      let body = [];
      let fence;
      for (const line of text.split("\n")) {
        const delimiter = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
        if (delimiter && !fence) fence = delimiter;
        else if (delimiter?.startsWith(fence)) fence = undefined;
        const call = !fence && /^([\w.-]+)(?:: |$)/.exec(line);
        if (call && tools.has(call[1])) {
          markdown(body.join("\n"), indent);
          body = [];
          plain(fg("muted", line), indent);
        } else body.push(line);
      }
      markdown(body.join("\n"), indent);
    },
  };
}

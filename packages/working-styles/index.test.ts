import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Theme, WorkingIndicatorOptions } from "@earendil-works/pi-coding-agent";
import { rgbColor, styleText, type Color, type TerminalColorMode } from "@earendil-works/pi-tui";
import { CYLON_PERIOD, cylonFrame } from "./working-cylon.ts";
import { HELIX_PERIOD, helixFrame } from "./working-helix.ts";
import {
  MATRIX_RAIN_COLUMNS,
  MATRIX_RAIN_PERIOD,
  MATRIX_RAIN_STEP_MS,
  matrixRainFrame,
} from "./working-matrix-rain.ts";
import {
  MATRIX_COLUMNS,
  MATRIX_PERIOD,
  MATRIX_STEP_MS,
  matrixFrame,
  type MatrixTheme,
  type ThinkingLevel,
} from "./working-matrix.ts";
import { SNAKE_PERIOD, snakeFrame } from "./working-snake.ts";
import { WAVE_PERIOD, WAVE_STEP_MS, waveFrame } from "./working-wave.ts";
import { TEXT_WIPE_PERIOD, TEXT_WIPE_STEP_MS, textWipeFrame } from "./working-text-wipe.ts";

const ANSI_SGR = /\x1b\[[0-9;]*m/g;
const stripAnsi = (value: string) => value.replace(ANSI_SGR, "");

function createMockTheme(
  colorMode: TerminalColorMode = "truecolor",
  appearance: Theme["appearance"] = "dark",
): MatrixTheme {
  const colors = {
    text: appearance === "light" ? rgbColor(20, 20, 20) : rgbColor(230, 230, 235),
    thinkingOff: rgbColor(120, 120, 130),
    thinkingMinimal: rgbColor(100, 130, 170),
    thinkingLow: rgbColor(80, 140, 220),
    thinkingMedium: rgbColor(130, 100, 230),
    thinkingHigh: rgbColor(190, 80, 220),
    thinkingXhigh: rgbColor(230, 70, 140),
    thinkingMax: rgbColor(250, 120, 50),
  } as Record<string, Color>;

  return {
    appearance,
    colors: colors as MatrixTheme["colors"],
    style: (text, options) =>
      styleText(
        text,
        {
          ...options,
          fg: typeof options.fg === "string" ? colors[options.fg] : options.fg,
          bg: undefined,
        },
        colorMode,
      ),
  };
}

const mockTheme = createMockTheme();

const agentDir = mkdtempSync(join(tmpdir(), "working-styles-test-"));
const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
process.env.PI_CODING_AGENT_DIR = agentDir;
after(() => {
  if (previousAgentDir === undefined) {
    delete process.env.PI_CODING_AGENT_DIR;
  } else {
    process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  }
  rmSync(agentDir, { recursive: true, force: true });
});
const configPath = join(agentDir, "extensions", "working-styles", "config.json");

const root = fileURLToPath(new URL("../", import.meta.resolve("@earendil-works/pi-coding-agent")));
const { loadExtensions } = await import(pathToFileURL(join(root, "dist/core/extensions/loader.js")).href);
const extensionPath = fileURLToPath(new URL("./index.ts", import.meta.url));
const slateAnimations = [
  { id: "waves", frame: waveFrame, period: WAVE_PERIOD, intervalMs: WAVE_STEP_MS, width: 7 },
  { id: "dna-helix", frame: helixFrame, period: HELIX_PERIOD, intervalMs: WAVE_STEP_MS, width: 7 },
  { id: "snake", frame: snakeFrame, period: SNAKE_PERIOD, intervalMs: WAVE_STEP_MS, width: 24 },
  {
    id: "cylon-scanner",
    frame: cylonFrame,
    period: CYLON_PERIOD,
    intervalMs: WAVE_STEP_MS,
    width: 12,
  },
];
const animations = [
  ...slateAnimations,
  {
    id: "matrix",
    frame: (tick: number) => matrixFrame(tick, mockTheme, "medium"),
    period: MATRIX_PERIOD,
    intervalMs: MATRIX_STEP_MS,
    width: MATRIX_COLUMNS,
  },
  {
    id: "matrix-rain",
    frame: (tick: number) => matrixRainFrame(tick, mockTheme, "medium"),
    period: MATRIX_RAIN_PERIOD,
    intervalMs: MATRIX_RAIN_STEP_MS,
    width: MATRIX_RAIN_COLUMNS,
  },
];

async function setup(mode = "tui", preserveConfig = false, thinkingLevel: ThinkingLevel = "medium") {
  if (!preserveConfig) {
    rmSync(configPath, { force: true });
  }
  const loaded = await loadExtensions([extensionPath], process.cwd());
  assert.deepEqual(loaded.errors, []);
  assert.equal(loaded.extensions.length, 1);
  const extension = loaded.extensions[0];
  assert.equal(extension.tools.size, 0);
  const command = extension.commands.get("working-style");
  assert.ok(command);
  const wipeCommand = extension.commands.get("working-text-wipe");
  assert.ok(wipeCommand);
  const speedCommand = extension.commands.get("working-speed");
  assert.ok(speedCommand);
  const messages: (string | undefined)[] = [];
  const indicators: (WorkingIndicatorOptions | undefined)[] = [];
  const notifications: { message: string; type: string }[] = [];
  const selections: { title: string; choices: string[] }[] = [];
  let selection: string | undefined;
  const ctx = {
    mode,
    thinkingLevel,
    ui: {
      theme: mockTheme,
      setWorkingIndicator: (options?: WorkingIndicatorOptions) => indicators.push(options),
      setWorkingMessage: (message?: string) => messages.push(message),
      notify: (message: string, type: string) => notifications.push({ message, type }),
      select: async (title: string, choices: string[]) => {
        selections.push({ title, choices });
        return selection;
      },
    },
  };
  for (const handler of extension.handlers.get("session_start") ?? []) {
    await handler({ type: "session_start", reason: "startup" }, ctx);
  }
  return {
    command,
    wipeCommand,
    speedCommand,
    messages,
    emit: async (type: string, event: Record<string, unknown> = {}) => {
      for (const handler of extension.handlers.get(type) ?? []) {
        await handler({ type, ...event }, ctx);
      }
    },
    setTheme: (theme: MatrixTheme) => {
      ctx.ui.theme = theme;
    },
    runWipe: (args: string) => wipeCommand.handler(args, ctx),
    runSpeed: (args: string) => speedCommand.handler(args, ctx),
    indicators,
    notifications,
    selections,
    run: (args: string) => command.handler(args, ctx),
    choose: (value?: string) => {
      selection = value;
    },
    setThinkingLevel: async (level: ThinkingLevel) => {
      const previousLevel = ctx.thinkingLevel;
      ctx.thinkingLevel = level;
      for (const handler of extension.handlers.get("thinking_level_select") ?? []) {
        await handler({ type: "thinking_level_select", level, previousLevel }, ctx);
      }
    },
  };
}

test("frame functions preserve Slate's wave, helix, snake, and scanner patterns", () => {
  assert.deepEqual(
    Array.from({ length: 8 }, (_, tick) => waveFrame(tick)),
    ["▅▇█▇▅▂▁", "▂▅▇█▇▅▂", "▁▂▅▇█▇▅", "▂▁▂▅▇█▇", "▄▂▁▂▅▇█", "▇▄▂▁▂▅▇", "█▇▄▂▁▂▅", "▇█▇▄▂▁▂"],
  );
  assert.deepEqual(
    Array.from({ length: 8 }, (_, tick) => helixFrame(tick)),
    ["\\▔▁▁\\▁\\", "▁╳▔▁╳\\▁", "▔\\╳▔▁╳▔", "╳▔\\╳▔▁╳", "▁\\▁\\▔▁▁", "▁╳\\▁╳▔▁", "▔▁╳▔\\╳▔", "╳▔▁╳▔\\╳"],
  );
  assert.equal(snakeFrame(0), ">    -~*'*~-,_,.-~*'*~-@");
  assert.equal(snakeFrame(4), "@>    ,.-~*'*~-,_,.-~*'*");
  assert.equal(snakeFrame(1055), "    ~*'*~-,_,.-~*'*~-,@>");
  for (let tick = 0; tick < CYLON_PERIOD; tick++) {
    const position = tick <= 8 ? tick : 16 - tick;
    assert.equal(cylonFrame(tick), `[${" ".repeat(position)}==${" ".repeat(8 - position)}]`);
  }
});

test("each animation has fixed-width frames and loops without a discontinuity", () => {
  for (const { frame, period, width } of slateAnimations) {
    for (let tick = 0; tick < period; tick++) {
      assert.equal([...frame(tick)].length, width);
      assert.equal(frame(tick), frame(tick + period));
      assert.doesNotMatch(frame(tick), /[\r\n\x1b]/);
    }
    for (const tick of [-1, NaN, Infinity, -Infinity]) {
      assert.equal(frame(tick), frame(0));
    }
  }

  for (const tick of [-1, NaN, Infinity, -Infinity]) {
    assert.equal(matrixFrame(tick), matrixFrame(0));
    assert.equal(matrixRainFrame(tick), matrixRainFrame(0));
  }

  for (let tick = 0; tick < MATRIX_PERIOD; tick++) {
    const plain = matrixFrame(tick);
    assert.doesNotMatch(plain, /[\r\n\x1b]/);
    assert.equal([...plain].length, MATRIX_COLUMNS);
    assert.equal(plain, matrixFrame(tick + MATRIX_PERIOD));
  }

  for (let tick = 0; tick < MATRIX_RAIN_PERIOD; tick++) {
    const plain = matrixRainFrame(tick);
    assert.doesNotMatch(plain, /[\r\n\x1b]/);
    assert.equal([...plain].length, MATRIX_RAIN_COLUMNS);
    assert.equal(plain, matrixRainFrame(tick + MATRIX_RAIN_PERIOD));
  }
});

test("matrixFrame renders half-width Katakana shaded from the thinking level color", () => {
  for (let tick = 0; tick < MATRIX_PERIOD; tick++) {
    const plain = matrixFrame(tick);
    assert.match(plain, /^[\uFF66-\uFF9D0-9 ]{12}$/);
    const rendered = matrixFrame(tick, mockTheme, "high");
    assert.equal(stripAnsi(rendered), plain);
    if (plain.trim().length > 0) {
      assert.match(rendered, ANSI_SGR);
    }
  }

  const truecolorDark = matrixFrame(0, createMockTheme("truecolor", "dark"), "high");
  const truecolorLight = matrixFrame(0, createMockTheme("truecolor", "light"), "high");
  const color256 = matrixFrame(0, createMockTheme("256color", "dark"), "high");
  const lowLevel = matrixFrame(0, mockTheme, "low");
  assert.match(truecolorDark, /\x1b\[1m/);
  assert.match(truecolorDark, /\x1b\[38;2;/);
  assert.match(color256, /\x1b\[38;5;/);
  assert.notEqual(truecolorDark, truecolorLight);
  assert.notEqual(truecolorDark, lowLevel);
  assert.equal(stripAnsi(truecolorDark), stripAnsi(color256));
  assert.equal(stripAnsi(truecolorDark), stripAnsi(lowLevel));
  assert.equal(stripAnsi(truecolorDark), stripAnsi(truecolorLight));
});

test("matrixRainFrame drops Braille dots downward and shades cells from the thinking level color", () => {
  const leftColumnMasks = Array.from({ length: 6 }, (_, tick) => {
    const firstCell = matrixRainFrame(tick)[0];
    return (firstCell.charCodeAt(0) - 0x2800) & 0x47;
  });
  // Sub-column 0 (offset 0, tail 2) descends row-by-row through the 4 vertical Braille rows.
  assert.deepEqual(leftColumnMasks, [0x01, 0x03, 0x07, 0x46, 0x44, 0x40]);

  const seenColors = new Set<string>();
  for (let tick = 0; tick < MATRIX_RAIN_PERIOD; tick++) {
    const plain = matrixRainFrame(tick);
    assert.match(plain, /^[\u2800-\u28FF ]{10}$/);
    const themed = matrixRainFrame(tick, mockTheme, "high");
    assert.equal(stripAnsi(themed), plain);
    for (const match of themed.matchAll(/\x1b\[38;2;(\d+;\d+;\d+)m/g)) {
      seenColors.add(match[1]);
    }
  }
  assert.equal(seenColors.size, 3);
  assert.notEqual(matrixRainFrame(0, mockTheme, "low"), matrixRainFrame(0, mockTheme, "max"));
});

test("loads in Pi and starts with waves using the native indicator API", async () => {
  const app = await setup();
  assert.deepEqual(app.indicators, [
    {
      frames: Array.from({ length: WAVE_PERIOD }, (_, tick) => waveFrame(tick)),
      intervalMs: 120,
    },
  ]);
  assert.deepEqual(app.notifications, []);
});

test("switches directly between all styles and restores Pi's default spinner", async () => {
  const app = await setup();
  for (const { id, frame, period, intervalMs } of animations) {
    await app.run(`  ${id.toUpperCase()}  `);
    assert.deepEqual(app.indicators.at(-1), {
      frames: Array.from({ length: period }, (_, tick) => frame(tick)),
      intervalMs,
    });
    assert.equal(app.notifications.at(-1)?.type, "info");
  }
  await app.run("default");
  assert.equal(app.indicators.at(-1), undefined);
  assert.equal(app.selections.length, 0);
});

test("picker selects a style and cancelling leaves it unchanged", async () => {
  const app = await setup();
  app.choose("snake");
  await app.run("");
  assert.deepEqual(app.selections[0], {
    title: "Working style (current: waves)",
    choices: [...animations.map(({ id }) => id), "default"],
  });
  assert.equal(app.indicators.at(-1)?.frames?.length, SNAKE_PERIOD);
  app.choose();
  await app.run(" ");
  assert.equal(app.selections.at(-1)?.title, "Working style (current: snake)");
  assert.equal(app.indicators.length, 2);
  assert.equal(app.notifications.length, 1);
  app.choose("default");
  await app.run("");
  assert.equal(app.indicators.at(-1), undefined);
});

test("invalid styles report usage without changing the active animation", async () => {
  const app = await setup();
  for (const invalid of ["unknown", "snake extra", "constructor", "__proto__"]) {
    await app.run(invalid);
    assert.equal(app.notifications.at(-1)?.type, "error");
    assert.match(app.notifications.at(-1)!.message, /Usage: \/working-style/);
  }
  assert.equal(app.indicators.length, 1);
});

test("argument completion lists the supported styles", async () => {
  const { command } = await setup();
  assert.deepEqual(
    command.getArgumentCompletions("").map(({ value }: { value: string }) => value),
    [...animations.map(({ id }) => id), "default"],
  );
  assert.deepEqual(command.getArgumentCompletions("DNA"), [{ value: "dna-helix", label: "DNA helix" }]);
  assert.deepEqual(command.getArgumentCompletions("mat"), [
    { value: "matrix", label: "Matrix" },
    { value: "matrix-rain", label: "Matrix rain" },
  ]);
  assert.equal(command.getArgumentCompletions("unknown"), null);
});

test("does not install animations or open pickers outside terminal mode", async () => {
  for (const mode of ["rpc", "print", "json"]) {
    const app = await setup(mode);
    await app.run("");
    await app.run("snake");
    assert.deepEqual(app.indicators, []);
    assert.deepEqual(app.selections, []);
    assert.ok(app.notifications.every(({ type }) => type === "warning"));
  }
});

test("persists selected style and default across reloads", async () => {
  const first = await setup();
  await first.run("matrix");
  assert.deepEqual(JSON.parse(readFileSync(configPath, "utf8")), { style: "matrix", textWipe: false, speed: 1 });

  const reloadedMatrix = await setup("tui", true);
  assert.deepEqual(reloadedMatrix.indicators, [
    {
      frames: Array.from({ length: MATRIX_PERIOD }, (_, tick) => matrixFrame(tick, mockTheme, "medium")),
      intervalMs: MATRIX_STEP_MS,
    },
  ]);

  await reloadedMatrix.run("default");
  assert.deepEqual(JSON.parse(readFileSync(configPath, "utf8")), { style: "default", textWipe: false, speed: 1 });

  const reloadedDefault = await setup("tui", true);
  assert.deepEqual(reloadedDefault.indicators, [undefined]);
});

test("invalid or unknown saved config falls back to waves without overwriting the file", async () => {
  mkdirSync(dirname(configPath), { recursive: true });
  for (const content of ["not JSON", '{"style":"unknown"}', '{"style":123}']) {
    writeFileSync(configPath, content);
    const app = await setup("tui", true);
    assert.deepEqual(app.indicators, [
      {
        frames: Array.from({ length: WAVE_PERIOD }, (_, tick) => waveFrame(tick)),
        intervalMs: WAVE_STEP_MS,
      },
    ]);
    assert.equal(readFileSync(configPath, "utf8"), content);
  }
});

test("save failure still applies style and emits a warning", async () => {
  const app = await setup();
  const temporaryPath = `${configPath}.${process.pid}.tmp`;
  mkdirSync(temporaryPath, { recursive: true });
  try {
    await app.run("snake");
    assert.equal(app.indicators.at(-1)?.frames?.length, SNAKE_PERIOD);
    assert.equal(app.notifications.at(-1)?.type, "warning");
    assert.match(app.notifications.at(-1)!.message, /Working style: Snake \(could not save:/);
  } finally {
    rmSync(temporaryPath, { recursive: true, force: true });
  }
});

test("cancelling, invalid args, and non-TUI mode do not create config", async () => {
  const app = await setup();
  app.choose();
  await app.run("");
  await app.run("unknown");
  assert.equal(existsSync(configPath), false);

  const rpc = await setup("rpc");
  await rpc.run("snake");
  assert.equal(existsSync(configPath), false);
});

test("thinking_level_select refreshes matrix and matrix-rain indicators only", async () => {
  const app = await setup("tui", false, "low");
  assert.equal(app.indicators.length, 1);

  await app.setThinkingLevel("high");
  assert.equal(app.indicators.length, 1);

  await app.run("default");
  const afterDefault = app.indicators.length;
  await app.setThinkingLevel("max");
  assert.equal(app.indicators.length, afterDefault);

  await app.run("matrix");
  const matrixMax = app.indicators.at(-1);
  await app.setThinkingLevel("low");
  assert.deepEqual(app.indicators.at(-1), {
    frames: Array.from({ length: MATRIX_PERIOD }, (_, tick) => matrixFrame(tick, mockTheme, "low")),
    intervalMs: MATRIX_STEP_MS,
  });
  assert.notDeepEqual(app.indicators.at(-1), matrixMax);

  await app.run("matrix-rain");
  const rainLow = app.indicators.at(-1);
  await app.setThinkingLevel("xhigh");
  assert.deepEqual(app.indicators.at(-1), {
    frames: Array.from({ length: MATRIX_RAIN_PERIOD }, (_, tick) => matrixRainFrame(tick, mockTheme, "xhigh")),
    intervalMs: MATRIX_RAIN_STEP_MS,
  });
  assert.notDeepEqual(app.indicators.at(-1), rainLow);
});

test("text wipe moves the highlight left to right, preserves the label, and loops", () => {
  const positions: number[] = [];
  // Compare each letter's color against the first highlighted letter's color.
  const firstHead = textWipeFrame(1, mockTheme).match(/^\x1b\[[0-9;]*m/)![0];
  for (let tick = 0; tick < TEXT_WIPE_PERIOD; tick++) {
    const frame = textWipeFrame(tick, mockTheme);
    assert.equal(stripAnsi(frame), "Working");
    assert.equal(frame, textWipeFrame(tick + TEXT_WIPE_PERIOD, mockTheme));
    const letters = frame.match(/\x1b\[[0-9;]*m.\x1b\[[0-9;]*m/g)!;
    const head = letters.findIndex((letter) => letter.startsWith(firstHead));
    if (head !== -1) {
      positions.push(head);
    }
  }
  assert.deepEqual(positions, [0, 1, 2, 3, 4, 5, 6]);
  for (const tick of [-1, NaN, Infinity, -Infinity]) {
    assert.equal(textWipeFrame(tick, mockTheme), textWipeFrame(0, mockTheme));
  }
  assert.notEqual(textWipeFrame(1, mockTheme, "low"), textWipeFrame(1, mockTheme, "high"));
  assert.notEqual(textWipeFrame(1, mockTheme), textWipeFrame(1, createMockTheme("truecolor", "light")));
  assert.match(textWipeFrame(1, createMockTheme("256color")), /\x1b\[38;5;/);
});

test("text wipe starts off and leaves working messages alone", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const app = await setup();
  await app.emit("agent_start");
  t.mock.timers.tick(1000);
  await app.emit("agent_end");
  await app.emit("session_shutdown");
  assert.deepEqual(app.messages, []);
  assert.equal(existsSync(configPath), false);
});

test("text wipe command has a picker, validation, and argument completion", async () => {
  const app = await setup();
  assert.deepEqual(app.wipeCommand.getArgumentCompletions(""), [
    { value: "on", label: "on" },
    { value: "off", label: "off" },
  ]);
  assert.deepEqual(app.wipeCommand.getArgumentCompletions("OF"), [{ value: "off", label: "off" }]);
  assert.equal(app.wipeCommand.getArgumentCompletions("unknown"), null);
  await app.runWipe("");
  for (const invalid of ["unknown", "on extra", "constructor", "__proto__"]) {
    await app.runWipe(invalid);
    assert.equal(app.notifications.at(-1)?.type, "error");
    assert.match(app.notifications.at(-1)!.message, /Usage: \/working-text-wipe/);
  }
  assert.equal(existsSync(configPath), false);
  assert.deepEqual(app.selections[0], {
    title: "Working text wipe (current: off)",
    choices: ["on", "off"],
  });
  app.choose("on");
  await app.runWipe("");
  assert.equal(app.notifications.at(-1)?.message, "Working text wipe: on");
  app.choose();
  await app.runWipe(" ");
  assert.equal(app.selections.at(-1)?.title, "Working text wipe (current: on)");
  assert.deepEqual(app.messages, []);
  await app.runWipe("  OFF  ");
  assert.equal(app.notifications.at(-1)?.message, "Working text wipe: off");
  assert.equal(app.indicators.length, 1);
});

test("text wipe animates immediately during a run without resetting any spinner", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const app = await setup();
  await app.emit("agent_start");
  await app.runWipe("  ON  ");
  assert.deepEqual(app.messages, [textWipeFrame(0, mockTheme, "medium")]);
  await app.runWipe("on");
  await app.emit("agent_start");
  t.mock.timers.tick(TEXT_WIPE_STEP_MS);
  assert.equal(app.messages.length, 2);
  assert.equal(app.messages.at(-1), textWipeFrame(1, mockTheme, "medium"));
  for (const style of [...animations.map(({ id }) => id), "default"]) {
    await app.run(style);
    const indicatorCount = app.indicators.length;
    t.mock.timers.tick(TEXT_WIPE_STEP_MS);
    assert.equal(app.indicators.length, indicatorCount);
    assert.equal(stripAnsi(app.messages.at(-1)!), "Working");
  }
  await app.runWipe("off");
  assert.equal(app.messages.at(-1), undefined);
  const stoppedCount = app.messages.length;
  t.mock.timers.tick(1000);
  await app.emit("agent_end");
  assert.equal(app.messages.length, stoppedCount);
});

test("text wipe reads current colors and stops on run end and every shutdown reason", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const app = await setup();
  await app.runWipe("on");
  await app.emit("agent_start");
  await app.setThinkingLevel("high");
  const lightTheme = createMockTheme("truecolor", "light");
  app.setTheme(lightTheme);
  t.mock.timers.tick(TEXT_WIPE_STEP_MS);
  assert.equal(app.messages.at(-1), textWipeFrame(1, lightTheme, "high"));
  await app.emit("agent_end");
  assert.equal(app.messages.at(-1), undefined);
  let stoppedCount = app.messages.length;
  t.mock.timers.tick(1000);
  assert.equal(app.messages.length, stoppedCount);

  for (const reason of ["quit", "reload", "new", "resume", "fork"]) {
    await app.emit("agent_start");
    assert.equal(app.messages.at(-1), textWipeFrame(0, lightTheme, "high"));
    await app.emit("session_shutdown", { reason });
    assert.equal(app.messages.at(-1), undefined);
    stoppedCount = app.messages.length;
    await app.emit("session_shutdown", { reason });
    t.mock.timers.tick(1000);
    assert.equal(app.messages.length, stoppedCount);
  }
});

test("both choices persist independently and old configurations leave text wipe off", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  mkdirSync(dirname(configPath), { recursive: true });
  writeFileSync(configPath, JSON.stringify({ style: "default" }));
  const app = await setup("tui", true);
  assert.deepEqual(app.indicators, [undefined]);
  await app.emit("agent_start");
  t.mock.timers.tick(1000);
  assert.deepEqual(app.messages, []);
  await app.emit("agent_end");
  await app.runWipe("on");
  assert.deepEqual(JSON.parse(readFileSync(configPath, "utf8")), { style: "default", textWipe: true, speed: 1 });
  await app.run("matrix");
  assert.deepEqual(JSON.parse(readFileSync(configPath, "utf8")), { style: "matrix", textWipe: true, speed: 1 });

  const reloaded = await setup("tui", true);
  assert.deepEqual(reloaded.messages, []);
  await reloaded.emit("agent_start");
  assert.equal(reloaded.messages.at(-1), textWipeFrame(0, mockTheme, "medium"));
  await reloaded.runWipe("off");
  assert.deepEqual(JSON.parse(readFileSync(configPath, "utf8")), { style: "matrix", textWipe: false, speed: 1 });
});

test("invalid saved wipe values stay off without overwriting configuration", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  mkdirSync(dirname(configPath), { recursive: true });
  for (const textWipe of ["true", 1, null, {}, false]) {
    const content = JSON.stringify({ style: "snake", textWipe });
    writeFileSync(configPath, content);
    const app = await setup("tui", true);
    await app.emit("agent_start");
    t.mock.timers.tick(1000);
    assert.deepEqual(app.messages, []);
    assert.equal(app.indicators[0]?.frames?.length, SNAKE_PERIOD);
    assert.equal(readFileSync(configPath, "utf8"), content);
  }
});

test("text wipe stays inactive outside TUI even with a saved enabled setting", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  mkdirSync(dirname(configPath), { recursive: true });
  const content = JSON.stringify({ style: "waves", textWipe: true });
  writeFileSync(configPath, content);
  for (const mode of ["rpc", "print", "json"]) {
    const app = await setup(mode, true);
    await app.emit("agent_start");
    await app.runWipe("");
    await app.runWipe("on");
    t.mock.timers.tick(1000);
    await app.emit("agent_end");
    await app.emit("session_shutdown");
    assert.deepEqual(app.messages, []);
    assert.deepEqual(app.selections, []);
    assert.ok(app.notifications.every(({ type }) => type === "warning"));
    assert.equal(readFileSync(configPath, "utf8"), content);
  }
});

test("text wipe applies despite save failure and reports a warning", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const app = await setup();
  await app.emit("agent_start");
  const temporaryPath = `${configPath}.${process.pid}.tmp`;
  mkdirSync(temporaryPath, { recursive: true });
  try {
    await app.runWipe("on");
    assert.equal(app.messages.at(-1), textWipeFrame(0, mockTheme, "medium"));
    assert.equal(app.notifications.at(-1)?.type, "warning");
    assert.match(app.notifications.at(-1)!.message, /Working text wipe: on \(could not save:/);
    await app.emit("agent_end");
    assert.equal(app.messages.at(-1), undefined);
  } finally {
    rmSync(temporaryPath, { recursive: true, force: true });
  }
});

test("working-speed command has a picker, cancellation, validation, and argument completion", async () => {
  const app = await setup();
  assert.deepEqual(app.speedCommand.getArgumentCompletions(""), [
    { value: "0.25x", label: "0.25x" },
    { value: "0.5x", label: "0.5x" },
    { value: "0.75x", label: "0.75x" },
    { value: "1x", label: "1x (default)" },
    { value: "1.25x", label: "1.25x" },
    { value: "1.5x", label: "1.5x" },
    { value: "2x", label: "2x" },
    { value: "3x", label: "3x" },
    { value: "4x", label: "4x" },
  ]);
  assert.deepEqual(app.speedCommand.getArgumentCompletions(" 1. "), [
    { value: "1.25x", label: "1.25x" },
    { value: "1.5x", label: "1.5x" },
  ]);
  assert.equal(app.speedCommand.getArgumentCompletions("9"), null);

  for (const invalid of ["0", "-1", "0.1", "5", "NaN", "unknown", "2x extra", "constructor", "__proto__"]) {
    await app.runSpeed(invalid);
    assert.equal(app.notifications.at(-1)?.type, "error");
    assert.match(app.notifications.at(-1)!.message, /Usage: \/working-speed/);
  }
  assert.equal(app.indicators.length, 1);
  assert.equal(existsSync(configPath), false);

  app.choose("2x");
  await app.runSpeed("");
  assert.deepEqual(app.selections[0], {
    title: "Working animation speed (current: 1x)",
    choices: ["0.25x", "0.5x", "0.75x", "1x", "1.25x", "1.5x", "2x", "3x", "4x"],
  });
  assert.equal(app.notifications.at(-1)?.message, "Working animation speed: 2x");
  assert.equal(app.indicators.at(-1)?.intervalMs, 60);

  const countBeforeCancel = app.indicators.length;
  app.choose();
  await app.runSpeed(" ");
  assert.equal(app.selections.at(-1)?.title, "Working animation speed (current: 2x)");
  assert.equal(app.indicators.length, countBeforeCancel);

  await app.runSpeed("  1.5X  ");
  assert.equal(app.indicators.at(-1)?.intervalMs, 80);
  await app.runSpeed("0.5");
  assert.equal(app.indicators.at(-1)?.intervalMs, 240);
  await app.runSpeed(".5x");
  assert.equal(app.indicators.at(-1)?.intervalMs, 240);
});

test("working-speed scales Slate, Matrix, and Pi default spinners and survives thinking level changes", async () => {
  const app = await setup();
  await app.runSpeed("2x");
  assert.equal(app.indicators.at(-1)?.intervalMs, Math.round(WAVE_STEP_MS / 2));

  await app.run("matrix");
  assert.equal(app.indicators.at(-1)?.intervalMs, Math.round(MATRIX_STEP_MS / 2));

  await app.setThinkingLevel("high");
  assert.deepEqual(app.indicators.at(-1), {
    frames: Array.from({ length: MATRIX_PERIOD }, (_, tick) => matrixFrame(tick, mockTheme, "high")),
    intervalMs: Math.round(MATRIX_STEP_MS / 2),
  });

  await app.run("matrix-rain");
  assert.equal(app.indicators.at(-1)?.intervalMs, Math.round(MATRIX_RAIN_STEP_MS / 2));

  await app.run("default");
  assert.deepEqual(app.indicators.at(-1), { intervalMs: 40 });

  await app.runSpeed("0.5x");
  assert.deepEqual(app.indicators.at(-1), { intervalMs: 160 });

  await app.runSpeed("1x");
  assert.equal(app.indicators.at(-1), undefined);
});

test("working-speed scales text wipe before and during a run without resetting or starting it when off", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const app = await setup();

  await app.runSpeed("2x");
  await app.emit("agent_start");
  t.mock.timers.tick(500);
  assert.deepEqual(app.messages, []);

  await app.runWipe("on");
  assert.deepEqual(app.messages, [textWipeFrame(0, mockTheme, "medium")]);
  t.mock.timers.tick(49);
  assert.equal(app.messages.length, 1);
  t.mock.timers.tick(1);
  assert.equal(app.messages.length, 2);
  assert.equal(app.messages.at(-1), textWipeFrame(1, mockTheme, "medium"));

  const beforeLiveSpeed = app.messages.length;
  await app.runSpeed("0.5x");
  // Changing speed mid-run restarts the timer in place without clearing the message.
  assert.equal(app.messages.length, beforeLiveSpeed);
  assert.notEqual(app.messages.at(-1), undefined);
  t.mock.timers.tick(199);
  assert.equal(app.messages.length, beforeLiveSpeed);
  t.mock.timers.tick(1);
  assert.equal(app.messages.length, beforeLiveSpeed + 1);
  assert.equal(app.messages.at(-1), textWipeFrame(2, mockTheme, "medium"));

  await app.emit("agent_end");
  assert.equal(app.messages.at(-1), undefined);
  const stoppedCount = app.messages.length;
  t.mock.timers.tick(1000);
  assert.equal(app.messages.length, stoppedCount);
});

test("working-speed persists independently, defaults old configs to 1x, and ignores invalid saved values", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  mkdirSync(dirname(configPath), { recursive: true });
  writeFileSync(configPath, JSON.stringify({ style: "waves", textWipe: true }));
  const oldConfigApp = await setup("tui", true);
  assert.equal(oldConfigApp.indicators[0]?.intervalMs, WAVE_STEP_MS);
  await oldConfigApp.emit("agent_start");
  t.mock.timers.tick(TEXT_WIPE_STEP_MS);
  assert.equal(oldConfigApp.messages.length, 2);
  await oldConfigApp.emit("agent_end");

  await oldConfigApp.runSpeed("2x");
  assert.deepEqual(JSON.parse(readFileSync(configPath, "utf8")), { style: "waves", textWipe: true, speed: 2 });

  await oldConfigApp.run("snake");
  assert.deepEqual(JSON.parse(readFileSync(configPath, "utf8")), { style: "snake", textWipe: true, speed: 2 });

  await oldConfigApp.runWipe("off");
  assert.deepEqual(JSON.parse(readFileSync(configPath, "utf8")), { style: "snake", textWipe: false, speed: 2 });

  const reloaded = await setup("tui", true);
  assert.equal(reloaded.indicators[0]?.intervalMs, Math.round(WAVE_STEP_MS / 2));

  for (const speed of [0, -1, 0.1, 5, "2x", null, {}]) {
    const content = JSON.stringify({ style: "snake", textWipe: false, speed });
    writeFileSync(configPath, content);
    const fallbackApp = await setup("tui", true);
    assert.equal(fallbackApp.indicators[0]?.intervalMs, WAVE_STEP_MS);
    assert.equal(readFileSync(configPath, "utf8"), content);
  }
});

test("working-speed stays inactive outside TUI and applies despite save failure", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  for (const mode of ["rpc", "print", "json"]) {
    const app = await setup(mode);
    await app.runSpeed("");
    await app.runSpeed("2x");
    assert.deepEqual(app.indicators, []);
    assert.deepEqual(app.selections, []);
    assert.ok(app.notifications.every(({ type }) => type === "warning"));
    assert.equal(existsSync(configPath), false);
  }

  const app = await setup();
  await app.runWipe("on");
  await app.emit("agent_start");
  const temporaryPath = `${configPath}.${process.pid}.tmp`;
  mkdirSync(temporaryPath, { recursive: true });
  try {
    await app.runSpeed("2x");
    assert.equal(app.indicators.at(-1)?.intervalMs, Math.round(WAVE_STEP_MS / 2));
    assert.equal(app.notifications.at(-1)?.type, "warning");
    assert.match(app.notifications.at(-1)!.message, /Working animation speed: 2x \(could not save:/);
    t.mock.timers.tick(50);
    assert.equal(app.messages.length, 2);
  } finally {
    rmSync(temporaryPath, { recursive: true, force: true });
  }
});

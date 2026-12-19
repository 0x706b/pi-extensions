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
  assert.deepEqual(JSON.parse(readFileSync(configPath, "utf8")), { style: "matrix" });

  const reloadedMatrix = await setup("tui", true);
  assert.deepEqual(reloadedMatrix.indicators, [
    {
      frames: Array.from({ length: MATRIX_PERIOD }, (_, tick) => matrixFrame(tick, mockTheme, "medium")),
      intervalMs: MATRIX_STEP_MS,
    },
  ]);

  await reloadedMatrix.run("default");
  assert.deepEqual(JSON.parse(readFileSync(configPath, "utf8")), { style: "default" });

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

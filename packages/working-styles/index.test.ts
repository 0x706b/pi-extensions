import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Theme, WorkingIndicatorOptions } from "@earendil-works/pi-coding-agent";
import { CYLON_PERIOD, cylonFrame } from "./working-cylon.ts";
import { HELIX_PERIOD, helixFrame } from "./working-helix.ts";
import {
  MATRIX_RAIN_COLUMNS,
  MATRIX_RAIN_PERIOD,
  MATRIX_RAIN_STEP_MS,
  matrixRainFrame,
} from "./working-matrix-rain.ts";
import { MATRIX_COLUMNS, MATRIX_PERIOD, MATRIX_STEP_MS, matrixFrame } from "./working-matrix.ts";
import { SNAKE_PERIOD, snakeFrame } from "./working-snake.ts";
import { WAVE_PERIOD, WAVE_STEP_MS, waveFrame } from "./working-wave.ts";

const ANSI_SGR = /\x1b\[[0-9;]*m/g;
const stripAnsi = (value: string) => value.replace(ANSI_SGR, "");

function createMockTheme(
  colorMode: ReturnType<Theme["getColorMode"]> = "truecolor",
): Pick<Theme, "fg" | "getColorMode"> {
  return {
    fg: (color, text) => `<${color}>${text}</${color}>`,
    getColorMode: () => colorMode,
  };
}

const mockTheme = createMockTheme();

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
    frame: (tick: number) => matrixFrame(tick, mockTheme),
    period: MATRIX_PERIOD,
    intervalMs: MATRIX_STEP_MS,
    width: MATRIX_COLUMNS,
  },
  {
    id: "matrix-rain",
    frame: (tick: number) => matrixRainFrame(tick, mockTheme),
    period: MATRIX_RAIN_PERIOD,
    intervalMs: MATRIX_RAIN_STEP_MS,
    width: MATRIX_RAIN_COLUMNS,
  },
];

async function setup(mode = "tui") {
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
    const rendered = matrixFrame(tick);
    assert.doesNotMatch(rendered, /[\r\n]/);
    assert.equal([...stripAnsi(rendered)].length, MATRIX_COLUMNS);
    assert.equal(rendered, matrixFrame(tick + MATRIX_PERIOD));
  }

  for (let tick = 0; tick < MATRIX_RAIN_PERIOD; tick++) {
    const plain = matrixRainFrame(tick);
    assert.doesNotMatch(plain, /[\r\n\x1b]/);
    assert.equal([...plain].length, MATRIX_RAIN_COLUMNS);
    assert.equal(plain, matrixRainFrame(tick + MATRIX_RAIN_PERIOD));
  }
});

test("matrixFrame renders half-width Katakana with ANSI Matrix green shading across color modes", () => {
  for (let tick = 0; tick < MATRIX_PERIOD; tick++) {
    const rendered = matrixFrame(tick);
    const plain = stripAnsi(rendered);
    assert.match(plain, /^[\uFF66-\uFF9D0-9 ]{12}$/);
    if (plain.trim().length > 0) {
      assert.ok(rendered.includes("\x1b[0m"));
    }
  }

  const truecolor = matrixFrame(0, createMockTheme("truecolor"));
  const color256 = matrixFrame(0, createMockTheme("256color"));
  assert.match(truecolor, /\x1b\[1;38;2;216;255;216m/);
  assert.match(color256, /\x1b\[1;38;5;194m/);
  assert.equal(stripAnsi(truecolor), stripAnsi(color256));
});

test("matrixRainFrame drops Braille dots downward and shades cells with theme colors", () => {
  const leftColumnMasks = Array.from({ length: 6 }, (_, tick) => {
    const firstCell = matrixRainFrame(tick)[0];
    return (firstCell.charCodeAt(0) - 0x2800) & 0x47;
  });
  // Sub-column 0 (offset 0, tail 2) descends row-by-row through the 4 vertical Braille rows.
  assert.deepEqual(leftColumnMasks, [0x01, 0x03, 0x07, 0x46, 0x44, 0x40]);

  const seenTokens = new Set<string>();
  for (let tick = 0; tick < MATRIX_RAIN_PERIOD; tick++) {
    const plain = matrixRainFrame(tick);
    assert.match(plain, /^[\u2800-\u28FF ]{10}$/);
    const themed = matrixRainFrame(tick, mockTheme);
    for (const match of themed.matchAll(/<(accent|muted|dim)>/g)) {
      seenTokens.add(match[1]);
    }
  }
  assert.deepEqual([...seenTokens].sort(), ["accent", "dim", "muted"]);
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

import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { WorkingIndicatorOptions } from "@earendil-works/pi-coding-agent";
import { CYLON_PERIOD, cylonFrame } from "./working-cylon.ts";
import { HELIX_PERIOD, helixFrame } from "./working-helix.ts";
import { SNAKE_PERIOD, snakeFrame } from "./working-snake.ts";
import { WAVE_PERIOD, waveFrame } from "./working-wave.ts";

const root = fileURLToPath(new URL("../", import.meta.resolve("@earendil-works/pi-coding-agent")));
const { loadExtensions } = await import(pathToFileURL(join(root, "dist/core/extensions/loader.js")).href);
const extensionPath = fileURLToPath(new URL("./index.ts", import.meta.url));
const animations = [
	{ id: "waves", frame: waveFrame, period: WAVE_PERIOD, width: 7 },
	{ id: "dna-helix", frame: helixFrame, period: HELIX_PERIOD, width: 7 },
	{ id: "snake", frame: snakeFrame, period: SNAKE_PERIOD, width: 24 },
	{ id: "cylon-scanner", frame: cylonFrame, period: CYLON_PERIOD, width: 12 },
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
	for (const { frame, period, width } of animations) {
		for (let tick = 0; tick < period; tick++) {
			assert.equal([...frame(tick)].length, width);
			assert.equal(frame(tick), frame(tick + period));
			assert.doesNotMatch(frame(tick), /[\r\n\x1b]/);
		}
		for (const tick of [-1, NaN, Infinity, -Infinity]) {
			assert.equal(frame(tick), frame(0));
		}
	}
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
	for (const { id, frame, period } of animations) {
		await app.run(`  ${id.toUpperCase()}  `);
		assert.deepEqual(app.indicators.at(-1), {
			frames: Array.from({ length: period }, (_, tick) => frame(tick)),
			intervalMs: 120,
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

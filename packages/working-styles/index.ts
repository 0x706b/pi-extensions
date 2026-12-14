import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { CYLON_PERIOD, cylonFrame } from "./working-cylon.ts";
import { HELIX_PERIOD, helixFrame } from "./working-helix.ts";
import { SNAKE_PERIOD, snakeFrame } from "./working-snake.ts";
import { WAVE_PERIOD, WAVE_STEP_MS, waveFrame } from "./working-wave.ts";

const STYLES = [
	{ id: "waves", label: "Waves", period: WAVE_PERIOD, frame: waveFrame },
	{ id: "dna-helix", label: "DNA helix", period: HELIX_PERIOD, frame: helixFrame },
	{ id: "snake", label: "Snake", period: SNAKE_PERIOD, frame: snakeFrame },
	{ id: "cylon-scanner", label: "Cylon scanner", period: CYLON_PERIOD, frame: cylonFrame },
] as const;

const CHOICES = [...STYLES.map(({ id, label }) => ({ value: id, label })), { value: "default", label: "Pi spinner" }];

export default function (pi: ExtensionAPI) {
	let style: (typeof STYLES)[number] | undefined = STYLES[0];

	const apply = (ctx: ExtensionContext) => {
		if (ctx.mode !== "tui") {
			return;
		}

		const current = style;
		ctx.ui.setWorkingIndicator(
			current
				? {
						frames: Array.from({ length: current.period }, (_, tick) => current.frame(tick)),
						intervalMs: WAVE_STEP_MS,
					}
				: undefined,
		);
	};

	pi.on("session_start", (_event, ctx) => apply(ctx));

	pi.registerCommand("working-style", {
		description: "Choose a working animation: waves, dna-helix, snake, cylon-scanner, or default",
		getArgumentCompletions: (prefix) => {
			const matches = CHOICES.filter(({ value }) => value.startsWith(prefix.toLowerCase()));
			return matches.length > 0 ? matches : null;
		},
		handler: async (args, ctx) => {
			if (ctx.mode !== "tui") {
				ctx.ui.notify("Working animations require Pi's interactive terminal mode.", "warning");
				return;
			}

			const choice =
				args.trim().toLowerCase() ||
				(await ctx.ui.select(
					`Working style (current: ${style?.id ?? "default"})`,
					CHOICES.map(({ value }) => value),
				));
			if (choice === undefined) {
				return;
			}

			const next = STYLES.find(({ id }) => id === choice);
			if (!next && choice !== "default") {
				ctx.ui.notify(`Usage: /working-style ${CHOICES.map(({ value }) => value).join(" | ")}`, "error");
				return;
			}

			style = next;
			apply(ctx);
			ctx.ui.notify(`Working style: ${style?.label ?? "Pi spinner"}`, "info");
		},
	});
}

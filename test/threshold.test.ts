import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BACKGROUND_CONTEXT, type Context, type NativeWatchable, withCancel } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import type { ModelRef } from "@earendil-works/pi-roam/v1/worker";
import type {
	OpenHarness,
	RunSettings,
	SessionSettings as SessionSettingsValue,
} from "@earendil-works/pi-roam/v1/worker/harness";
import type { CustomThresholdSettings } from "../contract.ts";
import { ThresholdController, thresholdRunSettings, thresholdTriggerTokens } from "../threshold.ts";

class Source<T> {
	current: T;
	readonly listeners = new Set<() => void>();

	constructor(initial: T) {
		this.current = initial;
	}

	set(next: T): void {
		this.current = next;
		for (const listener of [...this.listeners]) listener();
	}

	subscribe(listener: () => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}
}

function nativeWatchable<T>(source: Source<T>): NativeWatchable<T> {
	return {
		get value() {
			return source.current;
		},
		async watch(context: Context) {
			context.abortSignal?.throwIfAborted();
			let listener: ((call: { kind: "value"; value: T }) => Promise<void>) | undefined;
			const unsubscribe = source.subscribe(() => {
				void listener?.({ kind: "value", value: source.current });
			});
			const stop = async () => {
				unsubscribe();
			};
			context.abortSignal?.addEventListener("abort", () => void stop(), { once: true });
			return {
				get value() {
					return source.current;
				},
				start(next: (call: { kind: "value"; value: T }) => Promise<void>) {
					listener = next;
				},
				stop,
			} as never;
		},
	};
}

function sessionSettingsWith(main: string, ended = false): SessionSettingsValue {
	return { known: true, ended, main: main as ConversationKey } as unknown as SessionSettingsValue;
}

async function eventually(check: () => boolean, what: string, timeoutMs = 3_000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (!check()) {
		if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
		await new Promise((resolve) => setTimeout(resolve, 5));
	}
}

describe("custom threshold math", () => {
	it("takes the lower of the fixed token count and the percentage of the window", () => {
		// Percentage wins: 25% of 128,000 = 32,000 < 50,000.
		assert.equal(thresholdTriggerTokens({ tokens: 50_000, percent: 25 }, 128_000), 32_000);
		// Fixed token count wins: 10,000 < 50% of 128,000 (64,000).
		assert.equal(thresholdTriggerTokens({ tokens: 10_000, percent: 50 }, 128_000), 10_000);
	});

	it("builds modelOverrides only for the main model with background compaction off", () => {
		const model = { provider: "p1", modelId: "m1" };
		assert.deepEqual(thresholdRunSettings({ enabled: false, tokens: 10, percent: 50 }, model, 128_000), {});
		assert.deepEqual(thresholdRunSettings({ enabled: true, tokens: 10, percent: 50 }, undefined, 128_000), {});
		assert.deepEqual(thresholdRunSettings({ enabled: true, tokens: 10, percent: 50 }, model, undefined), {});
		assert.deepEqual(thresholdRunSettings({ enabled: true, tokens: 50_000, percent: 25 }, model, 128_000), {
			compaction: {
				modelOverrides: {
					"p1/m1": { reserveTokens: 96_000, backgroundTokens: 0 },
				},
			},
		});
	});
});

function controllerEnv(initialCustom: CustomThresholdSettings, initialModel: ModelRef) {
	const customSource = { value: initialCustom };
	const settings = new Source<SessionSettingsValue | undefined | null>(sessionSettingsWith("1"));
	const docs = new Map<number, Source<{ model?: ModelRef }>>([[1, new Source({ model: initialModel })]]);
	let openDocWatches = 0;
	const fakeDurable = {
		watchDoc: async (_token: unknown, id: number) => {
			let doc = docs.get(id);
			if (doc === undefined) {
				doc = new Source<{ model?: ModelRef }>({});
				docs.set(id, doc);
			}
			const watchContext = doc;
			let unsubscribe: (() => void) | undefined;
			return {
				get value() {
					return watchContext.current;
				},
				start(cb: (call: { kind: string }) => Promise<void>) {
					unsubscribe = watchContext.subscribe(() => void cb({ kind: "value" }));
					openDocWatches += 1;
				},
				async stop() {
					if (unsubscribe !== undefined) {
						unsubscribe();
						unsubscribe = undefined;
						openDocWatches -= 1;
					}
				},
			} as never;
		},
		snapshot: async (_token: unknown, id: number) => docs.get(id)?.current,
	};
	const openHarness = new Source<OpenHarness | undefined>({
		durable: fakeDurable,
		closing: false,
	} as unknown as OpenHarness);

	const widths: Record<string, number> = {};
	const applied: RunSettings[] = [];
	const controller = new ThresholdController({
		custom: () => customSource.value,
		sessionSettings: nativeWatchable(settings),
		openHarness: nativeWatchable(openHarness),
		contextWindow: async (model) => widths[`${model.provider}/${model.modelId}`],
		apply: (run) => applied.push(run),
		tickMs: 5_000,
	});
	return {
		controller,
		applied,
		docs,
		settings,
		openDocWatches: () => openDocWatches,
		setCustom(custom: CustomThresholdSettings) {
			customSource.value = custom;
			controller.notify();
		},
		setDocModel(id: number, model: ModelRef) {
			docs.get(id)!.set({ model });
		},
		setMain(key: string) {
			settings.set(sessionSettingsWith(key));
		},
		setWidth(key: string, width: number) {
			widths[key] = width;
		},
		last: () => applied.at(-1),
	};
}

describe("ThresholdController", () => {
	it("applies on enable, tracks main model and main conversation changes, and clears on disable", async () => {
		const { context, cancel } = withCancel(BACKGROUND_CONTEXT);
		const env = controllerEnv({ enabled: false, tokens: 50_000, percent: 25 }, { provider: "p1", modelId: "m1" });
		env.setWidth("p1/m1", 128_000);
		const running = env.controller.start(context);
		try {
			await new Promise((resolve) => setTimeout(resolve, 20));
			assert.deepEqual(env.applied, []);

			// Enable: percentage lower (25% of 128k = 32k < 50k).
			env.setCustom({ enabled: true, tokens: 50_000, percent: 25 });
			await eventually(() => env.applied.length > 0, "first override", 3_000);
			assert.deepEqual(env.last(), {
				compaction: { modelOverrides: { "p1/m1": { reserveTokens: 96_000, backgroundTokens: 0 } } },
			});

			// Edit values: tokens lower (10k < 50% of 128k = 64k).
			env.setCustom({ enabled: true, tokens: 10_000, percent: 50 });
			await eventually(() => JSON.stringify(env.last()).includes('"reserveTokens":118000'), "tokens-lower override");

			// Switch model on main conversation: new key only, percentage from new window.
			env.setCustom({ enabled: true, tokens: 50_000, percent: 20 });
			env.setWidth("p1/m2", 200_000);
			env.setDocModel(1, { provider: "p1", modelId: "m2" });
			await eventually(() => JSON.stringify(env.last()).includes("p1/m2"), "new model override");
			assert.deepEqual(env.last(), {
				compaction: { modelOverrides: { "p1/m2": { reserveTokens: 160_000, backgroundTokens: 0 } } },
			});
			assert.deepEqual(
				Object.keys((env.last() as { compaction: { modelOverrides: object } }).compaction.modelOverrides),
				["p1/m2"],
			);

			// Move main conversation (`setMain`): override follows the new main conversation's model.
			env.docs.set(2, new Source({ model: { provider: "p3", modelId: "m3" } }));
			env.setWidth("p3/m3", 100_000);
			env.setMain("2");
			await eventually(() => JSON.stringify(env.last()).includes("p3/m3"), "main conversation switch");
			assert.deepEqual(env.last(), {
				compaction: { modelOverrides: { "p3/m3": { reserveTokens: 80_000, backgroundTokens: 0 } } },
			});

			// Disable: empty RunSettings (no compaction field) and doc watch released.
			env.setCustom({ enabled: false, tokens: 50_000, percent: 20 });
			await eventually(() => JSON.stringify(env.last()) === "{}", "override cleared");
			await eventually(() => env.openDocWatches() === 0, "doc watch stopped");
		} finally {
			cancel(new Error("test finished"));
			await running;
		}
		assert.equal(env.openDocWatches(), 0);
	});

	it("ignores a superseded contextWindow read that finishes after the model changed", async () => {
		const { context, cancel } = withCancel(BACKGROUND_CONTEXT);
		const deferreds = new Map<string, (width: number) => void>();
		const applied: RunSettings[] = [];
		const settings = new Source<SessionSettingsValue | undefined | null>(sessionSettingsWith("1"));
		const docSource = new Source<{ model?: ModelRef }>({ model: { provider: "p1", modelId: "slow" } });
		const fakeDurable = {
			watchDoc: async () =>
				({
					get value() {
						return docSource.current;
					},
					start(cb: (call: { kind: string }) => Promise<void>) {
						docSource.subscribe(() => void cb({ kind: "value" }));
					},
					async stop() {},
				}) as never,
			snapshot: async () => docSource.current,
		};
		const openHarness = new Source<OpenHarness | undefined>({
			durable: fakeDurable,
			closing: false,
		} as unknown as OpenHarness);
		const controller = new ThresholdController({
			custom: () => ({ enabled: true, tokens: 100_000, percent: 50 }),
			sessionSettings: nativeWatchable(settings),
			openHarness: nativeWatchable(openHarness),
			contextWindow: (model) =>
				new Promise<number>((resolve) => {
					deferreds.set(`${model.provider}/${model.modelId}`, resolve);
				}),
			apply: (run) => applied.push(run),
			tickMs: 5_000,
		});
		const running = controller.start(context);
		try {
			await eventually(() => deferreds.has("p1/slow"), "first contextWindow read started");
			// Model changes while first read is still in flight; no notification can wake `wait` yet (loop is in `sync`).
			docSource.set({ model: { provider: "p2", modelId: "fast" } });
			controller.notify();
			deferreds.get("p1/slow")!(999_000);
			await eventually(() => deferreds.has("p2/fast"), "second contextWindow read started");
			deferreds.get("p2/fast")!(200_000);

			await eventually(() => applied.length > 0, "fast model override published");
			assert.deepEqual(applied, [
				{ compaction: { modelOverrides: { "p2/fast": { reserveTokens: 100_000, backgroundTokens: 0 } } } },
			]);
		} finally {
			cancel(new Error("test finished"));
			await running;
		}
	});
});

// Custom compaction threshold on Durable's native policy.
//
// Durable's generation checks `estimateContext(...) > contextWindow - policy.reserveTokens` in its `prepare` phase
// and starts a blocking compaction with reason `"threshold"` (`backgroundTokens: 0` keeps the default 32k background
// window from starting one much earlier). `compactionPolicy` resolves `modelOverrides[provider/model]` of the run
// settings ahead of a conversation's general fields, while other models keep their native policy.
//
// So enabling the custom threshold only contributes `HarnessSettings.compaction.modelOverrides` for the session's
// current main model, with `reserveTokens = contextWindow - min(tokens, floor(contextWindow * percent / 100))`.
// Percentage is computed from the main model's context window; switching the main model recomputes and replaces the
// override (never accumulates old model keys). Turning it off contributes no `compaction` field at all, so native
// policy applies untouched. Summary routing still belongs to `routeCompaction` (`threshold` reason).

import {
	type Context,
	type Host,
	type NativeWatchable,
	type PiRoamPrincipal,
	until,
	type WorkspaceId,
	withCancel,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { type ModelId, type ProviderId, SessionModels } from "@earendil-works/pi-roam/v1/providers";
import {
	AgentDoc,
	type AgentState,
	type ConversationId,
	type DocumentWatch,
	type ModelRef,
} from "@earendil-works/pi-roam/v1/worker";
import type {
	OpenHarness,
	RunSettings,
	SessionSettings as SessionSettingsValue,
} from "@earendil-works/pi-roam/v1/worker/harness";
import type { CustomThresholdSettings } from "./contract.ts";

/** The context size at which compaction triggers: the lower of `tokens` and `percent` of `contextWindow`. */
export function thresholdTriggerTokens(
	custom: Pick<CustomThresholdSettings, "tokens" | "percent">,
	contextWindow: number,
): number {
	const percent = Math.min(100, Math.max(1, Math.floor(custom.percent)));
	const byPercent = Math.floor((contextWindow * percent) / 100);
	return Math.max(0, Math.min(Math.floor(custom.tokens), byPercent));
}

/** The `RunSettings` contribution for custom threshold `custom` on the main model; `{}` when disabled or unknown. */
export function thresholdRunSettings(
	custom: CustomThresholdSettings,
	mainModel: ModelRef | undefined,
	contextWindow: number | undefined,
): RunSettings {
	if (!custom.enabled || mainModel === undefined || contextWindow === undefined || !(contextWindow > 0)) return {};
	const trigger = thresholdTriggerTokens(custom, contextWindow);
	const key = `${mainModel.provider}/${mainModel.modelId}`;
	return {
		compaction: {
			modelOverrides: {
				[key]: {
					reserveTokens: Math.max(0, contextWindow - trigger),
					backgroundTokens: 0,
				},
			},
		},
	};
}

/** Reads `contextWindow` of the main model through `SessionModels.definition` once its provider rows are complete. */
export async function contextWindowOfModel(
	host: Host<PiRoamPrincipal>,
	workspace: WorkspaceId,
	model: ModelRef,
	context: Context,
): Promise<number | undefined> {
	return host.root(async (ctx) => {
		const listed = withTicks(await ctx.get(SessionModels, { workspace, agents: "own" }), "worker");
		if (listed === undefined) return undefined;
		if (listed.complete.value !== true) {
			const { context: wait, cancel } = withCancel(ctx);
			const timer = setTimeout(() => cancel(new Error("timed out")), 10_000);
			try {
				await until(listed.complete, (complete) => complete, wait);
			} catch {
				return undefined;
			} finally {
				clearTimeout(timer);
				cancel();
			}
		}
		try {
			const found = (await listed.definition(
				{ provider: model.provider as ProviderId, model: model.modelId as ModelId },
				ctx,
			)) as { contextWindow?: unknown };
			const width = found?.contextWindow;
			return typeof width === "number" && Number.isFinite(width) && width > 0 ? Math.floor(width) : undefined;
		} catch {
			return undefined;
		}
	}, context);
}

export type ThresholdDeps = {
	readonly custom: () => CustomThresholdSettings;
	readonly sessionSettings: NativeWatchable<SessionSettingsValue | undefined | null>;
	readonly openHarness: NativeWatchable<OpenHarness | undefined>;
	readonly contextWindow: (model: ModelRef, context: Context) => Promise<number | undefined>;
	readonly apply: (run: RunSettings) => void;
	/** Periodic re-check interval in case a source change was missed (default 15 s). */
	readonly tickMs?: number;
	readonly warn?: (message: string) => void;
};

/**
 * Keeps `apply` given the `RunSettings` for the current main model and custom threshold until `context` ends.
 * Coalesces bursts of changes, never overlaps sync passes, and ignores results of superseded async reads.
 */
export class ThresholdController {
	readonly #deps: ThresholdDeps;
	readonly #tickMs: number;
	readonly #widths = new Map<string, number>();
	#doc:
		| { readonly durable: OpenHarness["durable"]; readonly id: number; readonly watch: DocumentWatch<AgentState> }
		| undefined;
	#epoch = 0;
	#wake: (() => void) | undefined;
	#appliedJson = JSON.stringify({});
	#lastWarning: string | undefined;

	constructor(deps: ThresholdDeps) {
		this.#deps = deps;
		this.#tickMs = deps.tickMs ?? 15_000;
	}

	/** Wakes the loop for changed inputs (custom threshold edited from outside a registry). */
	notify(): void {
		this.#epoch += 1;
		const wake = this.#wake;
		this.#wake = undefined;
		wake?.();
	}

	/** Runs until `context` aborts; stops every watch it opened on the way out. */
	async start(context: Context): Promise<void> {
		const signal = context.abortSignal;
		const abort = () => this.#wakeUp();
		signal?.addEventListener("abort", abort, { once: true });
		try {
			const settings = await this.#deps.sessionSettings.watch(context);
			const harness = await this.#deps.openHarness.watch(context);
			settings.start(async (call) => {
				if (call.kind === "value") this.notify();
			});
			harness.start(async (call) => {
				if (call.kind === "value") this.notify();
			});
			try {
				while (!signal?.aborted) {
					const seen = this.#epoch;
					try {
						await this.#sync(seen, context);
						this.#warn(undefined);
					} catch (error) {
						if (signal?.aborted) break;
						this.#warn(
							`Custom compaction threshold update failed: ${error instanceof Error ? error.message : String(error)}`,
						);
					}
					await this.#wait(seen, context);
				}
			} finally {
				await Promise.all([settings.stop(), harness.stop()]);
			}
		} finally {
			signal?.removeEventListener("abort", abort);
			await this.#closeDoc();
		}
	}

	#warn(message: string | undefined): void {
		if (message === undefined) {
			this.#lastWarning = undefined;
			return;
		}
		if (message === this.#lastWarning) return;
		this.#lastWarning = message;
		this.#deps.warn?.(message);
	}

	async #sync(seen: number, context: Context): Promise<void> {
		const custom = this.#deps.custom();
		const settings = this.#deps.sessionSettings.value;
		const open = this.#deps.openHarness.value;
		if (
			!custom.enabled ||
			settings == null ||
			!settings.known ||
			settings.ended ||
			open === undefined ||
			open.closing
		) {
			await this.#closeDoc();
			if (!this.#stale(seen, context)) this.#publish({});
			return;
		}
		const id = Number(settings.main);
		if (!Number.isSafeInteger(id)) {
			await this.#closeDoc();
			if (!this.#stale(seen, context)) this.#publish({});
			return;
		}
		const conversation = id as ConversationId;
		if (this.#doc === undefined || this.#doc.durable !== open.durable || this.#doc.id !== id) {
			await this.#closeDoc();
			const handle = await open.durable.watchDoc(AgentDoc, conversation, context);
			if (handle === undefined || this.#stale(seen, context)) {
				if (handle !== undefined) await handle.stop();
				return;
			}
			handle.start(async (call) => {
				if (call.kind === "value") this.notify();
			});
			this.#doc = { durable: open.durable, id, watch: handle };
		}
		const docWatch = this.#doc;
		const model =
			docWatch.watch.value?.model ?? (await open.durable.snapshot(AgentDoc, conversation, context))?.model;
		if (this.#stale(seen, context)) return;
		if (model === undefined) {
			this.#publish({});
			return;
		}
		const key = `${model.provider}/${model.modelId}`;
		let width = this.#widths.get(key);
		if (width === undefined) {
			width = await this.#deps.contextWindow(model, context);
			if (width !== undefined && width > 0) this.#widths.set(key, width);
		}
		if (this.#stale(seen, context)) return;
		this.#publish(thresholdRunSettings(custom, model, width));
	}

	#stale(seen: number, context: Context): boolean {
		return context.abortSignal?.aborted === true || seen !== this.#epoch;
	}

	#publish(run: RunSettings): void {
		const json = JSON.stringify(run);
		if (json === this.#appliedJson) return;
		this.#appliedJson = json;
		this.#deps.apply(run);
	}

	#wakeUp(): void {
		const wake = this.#wake;
		this.#wake = undefined;
		wake?.();
	}

	async #wait(seen: number, context: Context): Promise<void> {
		if (this.#epoch !== seen || context.abortSignal?.aborted === true) return;
		await new Promise<void>((resolve) => {
			let done = false;
			const finish = () => {
				if (done) return;
				done = true;
				if (this.#wake === finish) this.#wake = undefined;
				clearTimeout(timer);
				context.abortSignal?.removeEventListener("abort", finish);
				resolve();
			};
			const timer = setTimeout(finish, this.#tickMs);
			this.#wake = finish;
			context.abortSignal?.addEventListener("abort", finish, { once: true });
		});
	}

	async #closeDoc(): Promise<void> {
		const doc = this.#doc;
		this.#doc = undefined;
		if (doc !== undefined) await doc.watch.stop();
	}
}

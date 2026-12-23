// The worker installs one Durable compaction hook while the seeded settings value is held. The current value is read at compaction time.
// Held model providers (as the `ModelProvider` interface gives them) let compaction also reach a dedicated model that is not among the session's models in use.
// When the custom compaction threshold is enabled, its threshold policy is contributed to `HarnessSettings` for the session's current main model.

import { contribute, defineFacet, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { ModelProvider } from "@earendil-works/pi-roam/v1/providers";
import { CompactionTask, hook, WorkerRuntime } from "@earendil-works/pi-roam/v1/worker";
import {
	againWhen,
	HarnessSettings,
	type InterfaceHeld,
	type RunSettings,
	SessionHarness,
	SessionSettings,
	thingHarness,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { ModelProviderCode } from "@earendil-works/pi-roam/v1/worker/providers";
import { routeCompaction } from "./compaction.ts";
import {
	CompactionSettingsKind,
	type CustomThresholdSettings,
	FIRST_CUSTOM_THRESHOLD,
	FIRST_SETTINGS,
	withCustomThreshold,
} from "./contract.ts";
import { compactionPlugin } from "./plugin.ts";
import { contextWindowOfModel, ThresholdController } from "./threshold.ts";

export default defineFacet((host) => {
	contribute(host, compactionPlugin.id("models"), (object) => {
		// Read from the worker's host rather than declared as a dependency: in a worker without `pi.providers`
		// (`testHarness`) `ModelProviderCode` isn't served, and a declared registry dependency would park on it.
		const runtime = object.registry(WorkerRuntime);
		let heldProviders: readonly InterfaceHeld<typeof ModelProvider>[] = [];
		let workspace: WorkspaceId | undefined;
		let currentCustom: CustomThresholdSettings = { ...FIRST_CUSTOM_THRESHOLD };

		// Custom threshold: `{}` while disabled, so `HarnessSettings` keeps no `compaction` field from this plugin and
		// native policy applies untouched. While enabled it sets `compaction.modelOverrides` for the main model only.
		const thresholdRun = object.writable<RunSettings>({});
		object.contribute(HarnessSettings, thresholdRun);
		const thresholds = new ThresholdController({
			custom: () => currentCustom,
			sessionSettings: object.registry(SessionSettings),
			openHarness: object.registry(SessionHarness),
			contextWindow: (model, context) =>
				workspace === undefined
					? Promise.resolve(undefined)
					: contextWindowOfModel(runtime.value.host, workspace, model, context),
			apply: (run) => thresholdRun.set(run),
			warn: (message) => console.warn(`[pi-roam-compaction-model] ${message}`),
		});
		object.onLive(async (ctx) => {
			await thresholds.start(ctx);
		});

		thingHarness(object, ModelProvider, (things) => {
			heldProviders = things;
			return {};
		});
		thingHarness(object, CompactionSettingsKind, (things, objects) => {
			// The nearest settings value wins. The seeded Pi value is the normal, settings-page-managed one.
			const selected = things.at(-1);
			const settingsMember = selected?.ref.settings;
			workspace = objects.here.info.value.workspace;
			currentCustom = withCustomThreshold(settingsMember?.value ?? FIRST_SETTINGS).customThreshold;
			thresholds.notify();
			const currentWorkspace = workspace;
			return {
				description:
					"Routes native context compaction to a dedicated model, with fallback to the conversation's main model.",
				...(settingsMember === undefined
					? {}
					: { again: againWhen([settingsMember], (value) => value.customThreshold) }),
				hooks: [
					hook(CompactionTask, {
						beforeCompact: (compaction, api, context) =>
							routeCompaction(
								compaction,
								api,
								context,
								selected?.ref.settings?.value ?? FIRST_SETTINGS,
								undefined,
								{
									workspace: () => currentWorkspace,
									provider: (provider) => heldProviders.findLast((held) => held.thing === provider),
									code: (kind) => {
										const code = runtime.value.host.usableRegistry(ModelProviderCode)?.value;
										return code?.get(kind)?.value;
									},
								},
							),
					}),
				],
			};
		});
	});
});

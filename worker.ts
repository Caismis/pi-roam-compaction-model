// The worker installs one Durable compaction hook while the seeded settings value is held. The current value is read at compaction time.
// Held model providers (as the `ModelProvider` interface gives them) let compaction also reach a dedicated model that is not among the session's models in use.

import { contribute, defineFacet } from "@earendil-works/pi-roam/v1";
import { ModelProvider } from "@earendil-works/pi-roam/v1/providers";
import { CompactionTask, hook, WorkerRuntime } from "@earendil-works/pi-roam/v1/worker";
import { type InterfaceHeld, thingHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { ModelProviderCode } from "@earendil-works/pi-roam/v1/worker/providers";
import { routeCompaction } from "./compaction.ts";
import { CompactionSettingsKind, FIRST_SETTINGS } from "./contract.ts";
import { compactionPlugin } from "./plugin.ts";

export default defineFacet((host) => {
	contribute(host, compactionPlugin.id("models"), (object) => {
		// Read from the worker's host rather than declared as a dependency: in a worker without `pi.providers`
		// (`testHarness`) `ModelProviderCode` isn't served, and a declared registry dependency would park on it.
		const runtime = object.registry(WorkerRuntime);
		let heldProviders: readonly InterfaceHeld<typeof ModelProvider>[] = [];
		thingHarness(object, ModelProvider, (things) => {
			heldProviders = things;
			return {};
		});
		thingHarness(object, CompactionSettingsKind, (things, objects) => {
			// The nearest settings value wins. The seeded Pi value is the normal, settings-page-managed one.
			const selected = things.at(-1);
			const workspace = objects.here.info.value.workspace;
			return {
				description:
					"Routes native context compaction to a dedicated model, with fallback to the conversation's main model.",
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
									workspace: () => workspace,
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

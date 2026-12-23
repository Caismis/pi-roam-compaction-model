// The worker installs one Durable compaction hook while the seeded settings value is held. The current value is read at compaction time.

import { defineFacet } from "@earendil-works/pi-roam/v1";
import { CompactionTask, hook } from "@earendil-works/pi-roam/v1/worker";
import { thingHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { routeCompaction } from "./compaction.ts";
import { CompactionSettingsKind, FIRST_SETTINGS } from "./contract.ts";

export default defineFacet((_host, self) => {
	thingHarness(self, CompactionSettingsKind, (things) => {
		// The nearest settings value wins. The seeded Pi value is the normal, settings-page-managed one.
		const selected = things.at(-1);
		return {
			description:
				"Routes native context compaction to a dedicated model, with fallback to the conversation's main model.",
			hooks: [
				hook(CompactionTask, {
					beforeCompact: (compaction, api, context) =>
						routeCompaction(compaction, api, context, selected?.ref.settings?.value ?? FIRST_SETTINGS),
				}),
			],
		};
	});
});

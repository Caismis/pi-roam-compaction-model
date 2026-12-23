// Server persistence for the seeded settings value. Partial writes are merged in one store update so concurrent field edits both survive.

import { defineFacet } from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import {
	CompactionSettings,
	CompactionSettingsKind,
	FIRST_SETTINGS,
	migrateStoredSettings,
	withCustomThreshold,
	withoutCustomThreshold,
} from "./contract.ts";
import { compactionPlugin } from "./plugin.ts";

const StoredSettings = compactionPlugin.thingValue(CompactionSettingsKind, "stored-settings", {
	version: 2,
	schema: CompactionSettings,
	empty: FIRST_SETTINGS,
	migrate: migrateStoredSettings,
});

export default defineFacet((host) => {
	thingServer(host, CompactionSettingsKind, {
		values: [StoredSettings],
		accepts: {
			1: {
				state: {
					settings: (current) => withoutCustomThreshold(current),
				},
				methods: {
					setFields: {
						args: (old) => ({ ...old }),
						result: (current) => withoutCustomThreshold(current),
					},
				},
			},
		},
		implement: ({ thing, self }) => {
			const stored = StoredSettings.at(self, thing);
			return {
				settings: () => stored.value,
				setFields: async (fields, ctx) => {
					let written = withCustomThreshold(stored.value.value);
					await stored.update((current) => {
						const next = withCustomThreshold({ ...current, ...fields });
						written = {
							mode: next.mode,
							model: next.model === null ? null : { ...next.model },
							reasons: [...next.reasons],
							customThreshold: next.customThreshold,
						};
						return written;
					}, ctx);
					return written;
				},
			};
		},
		making: async ({ thing, input }, ctx) => {
			await StoredSettings.start(thing, withCustomThreshold(input.settings), ctx);
		},
	});
});

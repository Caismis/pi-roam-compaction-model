// The server-backed settings contract. The settings page is the only UI; this kind has no conversation or thing-page registration.

import {
	admin,
	arr,
	editor,
	method,
	nul,
	obj,
	oneOf,
	opt,
	type Static,
	union,
	viewer,
} from "@earendil-works/pi-roam/v1";
import { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { messages } from "./messages.ts";
import { compactionPlugin } from "./plugin.ts";

export const CompactionReason = oneOf("manual", "threshold", "overflow");
export type CompactionReason = Static<typeof CompactionReason>;

export const CompactionMode = oneOf("follow-main", "dedicated");
export type CompactionMode = Static<typeof CompactionMode>;

export const CompactionSettings = obj({
	mode: CompactionMode,
	model: union([ModelChoice, nul()]),
	reasons: arr(CompactionReason),
});
export type CompactionSettings = Static<typeof CompactionSettings>;

export const CompactionSettingsFields = {
	mode: opt(CompactionMode),
	model: opt(union([ModelChoice, nul()])),
	reasons: opt(arr(CompactionReason)),
};
export type CompactionSettingsFields = Partial<CompactionSettings>;

export const FIRST_SETTINGS: CompactionSettings = {
	mode: "follow-main",
	model: null,
	reasons: ["manual", "threshold", "overflow"],
};

/** One seeded settings value at Pi, inherited by sessions below it. */
export const CompactionSettingsKind = compactionPlugin.thing("settings", {
	version: 1,
	make: { atLeast: { people: editor, agents: admin } },
	override: true,
	appliesOnlyBelow: true,
	state: { settings: CompactionSettings },
	methods: {
		setFields: method(obj(CompactionSettingsFields), CompactionSettings),
	},
	ticks: {
		read: { label: messages.message("tickRead"), gives: ["settings"], atLeast: viewer },
		edit: {
			label: messages.message("tickEdit"),
			gives: ["read", "setFields"],
			atLeast: { people: editor, agents: admin },
		},
	},
	input: obj({ settings: CompactionSettings }),
	seed: { name: "Compaction model", input: { settings: FIRST_SETTINGS } },
});

export type CompactionSettingsId = import("@earendil-works/pi-roam/v1").IdOf<typeof CompactionSettingsKind>;

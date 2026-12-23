// The server-backed settings contract. The settings page is the only UI; this kind has no conversation or thing-page registration.

import {
	admin,
	arr,
	bool,
	editor,
	int,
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

/**
 * Custom compaction threshold: compacts once the context reaches either `tokens` or `percent` of the current main
 * model's context window, whichever comes first (the lower of the two). Needs no model of its own.
 */
export const CustomThresholdSettings = obj({
	enabled: bool(),
	tokens: int({ min: 1 }),
	percent: int({ min: 1, max: 100 }),
});
export type CustomThresholdSettings = Static<typeof CustomThresholdSettings>;

export const FIRST_CUSTOM_THRESHOLD: CustomThresholdSettings = {
	enabled: false,
	tokens: 100_000,
	percent: 80,
};

const CompactionSettingsV1 = obj({
	mode: CompactionMode,
	model: union([ModelChoice, nul()]),
	reasons: arr(CompactionReason),
});
type CompactionSettingsV1 = Static<typeof CompactionSettingsV1>;

const CompactionSettingsFieldsV1 = {
	mode: opt(CompactionMode),
	model: opt(union([ModelChoice, nul()])),
	reasons: opt(arr(CompactionReason)),
};

export const CompactionSettings = obj({
	mode: CompactionMode,
	model: union([ModelChoice, nul()]),
	reasons: arr(CompactionReason),
	customThreshold: opt(CustomThresholdSettings),
});
export type CompactionSettings = Static<typeof CompactionSettings>;

export const CompactionSettingsFields = {
	mode: opt(CompactionMode),
	model: opt(union([ModelChoice, nul()])),
	reasons: opt(arr(CompactionReason)),
	customThreshold: opt(CustomThresholdSettings),
};
export type CompactionSettingsFields = Partial<CompactionSettings>;

export type ResolvedCompactionSettings = CompactionSettings & { customThreshold: CustomThresholdSettings };

/** Settings with `customThreshold` filled in (older stored values leave it out). */
export function withCustomThreshold(settings: CompactionSettings): ResolvedCompactionSettings {
	const custom = settings.customThreshold;
	return {
		mode: settings.mode,
		model: settings.model,
		reasons: settings.reasons,
		customThreshold: custom === undefined ? { ...FIRST_CUSTOM_THRESHOLD } : { ...custom },
	};
}

/** Drops `customThreshold` for a version 1 reader. */
export function withoutCustomThreshold(settings: CompactionSettings): CompactionSettingsV1 {
	const { customThreshold: _omitted, ...rest } = settings;
	return rest;
}

/** Migration from stored-settings version 1 (no `customThreshold` field) to version 2. */
export function migrateStoredSettings(old: unknown, from: number): CompactionSettings {
	if (from > 1) return withCustomThreshold(old as CompactionSettings);
	const legacy = (old ?? {}) as Partial<CompactionSettings>;
	return withCustomThreshold({
		mode: legacy.mode ?? "follow-main",
		model: legacy.model ?? null,
		reasons: legacy.reasons ?? ["manual", "threshold", "overflow"],
	});
}

const FIRST_SETTINGS_V1: CompactionSettingsV1 = {
	mode: "follow-main",
	model: null,
	reasons: ["manual", "threshold", "overflow"],
};

export const FIRST_SETTINGS: CompactionSettings = {
	...FIRST_SETTINGS_V1,
	customThreshold: { ...FIRST_CUSTOM_THRESHOLD },
};

const baseKind = compactionPlugin.thing("settings", {
	version: 1,
	make: { atLeast: { people: editor, agents: admin } },
	override: true,
	appliesOnlyBelow: true,
	state: { settings: CompactionSettingsV1 },
	methods: {
		setFields: method(obj(CompactionSettingsFieldsV1), CompactionSettingsV1),
	},
	ticks: {
		read: { label: messages.message("tickRead"), gives: ["settings"], atLeast: viewer },
		edit: {
			label: messages.message("tickEdit"),
			gives: ["read", "setFields"],
			atLeast: { people: editor, agents: admin },
		},
	},
	input: obj({ settings: CompactionSettingsV1 }),
	seed: { name: "Compaction model", input: { settings: FIRST_SETTINGS_V1 } },
});

/**
 * One seeded settings value at Pi, inherited by sessions below it. Version 2 adds optional `customThreshold`; version 1
 * stays in its history (and in `accepts` on the server) so holders of older references keep working.
 */
export const CompactionSettingsKind = baseKind.evolve(
	(editor) =>
		editor
			.state("settings", CompactionSettings)
			.method("setFields", obj(CompactionSettingsFields), CompactionSettings),
	{
		input: obj({ settings: CompactionSettings }),
		seed: { name: "Compaction model", input: { settings: FIRST_SETTINGS } },
	},
);

export type CompactionSettingsId = import("@earendil-works/pi-roam/v1").IdOf<typeof CompactionSettingsKind>;

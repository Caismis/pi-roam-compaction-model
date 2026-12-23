import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { type Context, BACKGROUND_CONTEXT as context, until } from "@earendil-works/pi-roam/v1";
import type { ProviderId } from "@earendil-works/pi-roam/v1/providers";
import { ids, type KindServer, kindServer, within } from "@earendil-works/pi-roam/v1/testing";
import {
	CompactionSettingsKind,
	FIRST_CUSTOM_THRESHOLD,
	FIRST_SETTINGS,
	migrateStoredSettings,
	withCustomThreshold,
} from "../contract.ts";
import { compactionPlugin } from "../plugin.ts";
import server from "../server.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const MODEL = { provider: "provider_1" as ProviderId, model: ids.model("fast-model"), thinking: "low" } as const;

let k: KindServer<typeof CompactionSettingsKind>;
beforeEach(async () => {
	k = await kindServer({ name: compactionPlugin.name, root: ROOT, server }, CompactionSettingsKind, context);
});
afterEach(() => k.close());

describe("settings storage", () => {
	it("starts from the make input and merges partial writes", async () => {
		const workspace = await k.workspace(ids.session("settings-write"));
		const thing = await k.thingIn(workspace, "Compaction model", { settings: FIRST_SETTINGS });
		const ann = await k.person("Ann", workspace);
		await k.holding(ann, workspace, thing, async (ref, ctx) => {
			assert.deepEqual(ref.settings?.value, FIRST_SETTINGS);
			const dedicated = await ref.setFields!({ mode: "dedicated", model: MODEL }, ctx);
			assert.equal(dedicated.mode, "dedicated");
			assert.deepEqual(dedicated.model, MODEL);
			assert.deepEqual(dedicated.reasons, ["manual", "threshold", "overflow"]);
			const filtered = await ref.setFields!({ reasons: ["manual"] }, ctx);
			assert.equal(filtered.mode, "dedicated");
			assert.deepEqual(filtered.model, MODEL);
			assert.deepEqual(filtered.reasons, ["manual"]);
			await until(ref.settings!, (value) => value.reasons.length === 1, within("the settings write", ctx));
		});
	});

	it("migrates version 1 stored settings without customThreshold to version 2", () => {
		const migrated = migrateStoredSettings({ mode: "dedicated", model: MODEL, reasons: ["manual"] }, 1);
		assert.deepEqual(migrated, {
			mode: "dedicated",
			model: MODEL,
			reasons: ["manual"],
			customThreshold: FIRST_CUSTOM_THRESHOLD,
		});
	});

	it("merges custom threshold fields and fills defaults for settings without them", async () => {
		assert.deepEqual(
			withCustomThreshold({ mode: "follow-main", model: null, reasons: ["manual"] }).customThreshold,
			FIRST_CUSTOM_THRESHOLD,
		);
		const workspace = await k.workspace(ids.session("settings-threshold"));
		const thing = await k.thingIn(workspace, "Compaction model", { settings: FIRST_SETTINGS });
		const ann = await k.person("Ann", workspace);
		await k.holding(ann, workspace, thing, async (ref, ctx) => {
			assert.deepEqual(ref.settings?.value, FIRST_SETTINGS);
			const custom = { enabled: true, tokens: 40_000, percent: 60 };
			const updated = await ref.setFields!({ customThreshold: custom }, ctx);
			assert.deepEqual(updated.customThreshold, custom);
			assert.equal(updated.mode, "follow-main");
			assert.deepEqual(updated.reasons, ["manual", "threshold", "overflow"]);

			const afterMode = await ref.setFields!({ mode: "dedicated" }, ctx);
			assert.equal(afterMode.mode, "dedicated");
			assert.deepEqual(afterMode.customThreshold, custom);
			await until(
				ref.settings!,
				(value) => value.customThreshold?.tokens === 40_000,
				within("the threshold write", ctx),
			);
		});
	});

	it("keeps serving version 1 contract holders through history and accepts mappings", async () => {
		const versions = CompactionSettingsKind.info.versions;
		assert.equal(versions.length, 2);
		const v1 = versions[0]?.contract;
		assert.ok(v1);
		assert.equal(v1.version, 1);

		const workspace = await k.workspace(ids.session("settings-v1-reader"));
		const thing = await k.thingIn(workspace, "Compaction model", { settings: FIRST_SETTINGS });
		const ann = await k.person("Ann", workspace);
		await k.holding(ann, workspace, thing, async (ref, ctx) => {
			const custom = { enabled: true, tokens: 40_000, percent: 60 };
			await ref.setFields!({ customThreshold: custom }, ctx);

			const oldRef = (await ctx.get(v1, { workspace, thing })) as unknown as {
				readonly settings?: { readonly value: Record<string, unknown> };
				readonly setFields?: (
					fields: Record<string, unknown>,
					context: Context,
				) => Promise<Record<string, unknown>>;
			};
			const seen = oldRef.settings?.value;
			assert.ok(seen);
			assert.equal(seen.mode, "follow-main");
			assert.equal("customThreshold" in seen, false);

			const written = await oldRef.setFields!({ mode: "dedicated" }, ctx);
			assert.equal(written.mode, "dedicated");
			assert.equal("customThreshold" in written, false);
			// The v1 write left v2's customThreshold untouched.
			assert.deepEqual(ref.settings?.value.customThreshold, custom);
		});
	});

	it("keeps a viewer read-only", async () => {
		const workspace = await k.workspace(ids.session("settings-read"));
		const thing = await k.thingIn(workspace, "Compaction model", { settings: FIRST_SETTINGS });
		const ann = await k.person("Ann", workspace);
		await k.role(workspace, thing, { kind: "person", person: ann.person }, "viewer");
		await k.holding(ann, workspace, thing, async (ref) => {
			assert.deepEqual(ref.settings?.value, FIRST_SETTINGS);
			assert.equal(ref.setFields, undefined);
		});
	});
});

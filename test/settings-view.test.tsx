import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns, standIn, standInValue } from "@earendil-works/pi-roam/v1/testing/page";
import { waitFor } from "@testing-library/dom";
import { CompactionSettingsKind, FIRST_SETTINGS } from "../contract.ts";
import { messages } from "../messages.ts";
import { compactionPlugin } from "../plugin.ts";
import web, { CompactionModelSection } from "../web.tsx";

const pi = ids.workspace("pi");
const settingsThing = ids.thing("settings", CompactionSettingsKind);

let page: PageStandIns;
let stored: ReturnType<typeof standInValue<typeof FIRST_SETTINGS>>;
let ticks = ["read", "edit"];

beforeEach(async () => {
	ticks = ["read", "edit"];
	stored = standInValue(FIRST_SETTINGS);
	page = await pageStandIns(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				things: [{ thing: settingsThing, kind: CompactionSettingsKind.name, name: "Compaction model", ticks }],
			},
			serve: [
				standIn(CompactionSettingsKind, ({ self }) => ({
					settings: () => stored.watch(self),
					setFields: async (fields) => {
						stored.set({ ...stored.value, ...fields });
						return stored.value;
					},
				})),
			],
			builtIns: ["things", "preferences", "providers"],
			facets: [{ name: compactionPlugin.name, facet: web }],
			address: `/w/${pi}`,
		},
		context,
	);
	page.render(<CompactionModelSection onPiece={() => {}} piece={[]} />);
	await page.screen.findByText("Follow main model");
});
afterEach(() => page.close(context));

describe("settings menu", () => {
	it("switches to a dedicated model and edits trigger filters", async () => {
		assert.equal(page.screen.queryByText("Manual compaction"), null);
		const trigger = (await page.screen.findByText("Follow main model")).closest("button");
		assert.ok(trigger);
		await page.user.click(trigger);
		const dedicated = await page.screen.findByText("Use dedicated model");
		await page.user.click(dedicated);
		await page.screen.findByText("Manual compaction");
		await waitFor(() => assert.equal(stored.value.mode, "dedicated"));

		const manual = page.screen.getByRole("switch", { name: /Manual compaction/ });
		await page.user.click(manual);
		await waitFor(() => assert.deepEqual(stored.value.reasons, ["threshold", "overflow"]));
	});

	it("is read-only without Edit", async () => {
		page.behavior.setTicks(settingsThing, ["read"]);
		await waitFor(() => assert.equal(page.screen.queryByRole("button", { name: /Follow main model/ }), null));
		assert.ok(await page.screen.findByText("Follow main model"));
	});

	it("offers English and both Simplified Chinese locale names", () => {
		assert.ok(page.screen.getByText("Follow main model leaves Pi's native compaction flow untouched."));
		const locales = messages.translations.map((entry) => entry.locale);
		assert.deepEqual(locales, ["en", "zh-CN", "zh-Hans"]);
		const chinese = messages.translations.filter((entry) => entry.locale.startsWith("zh-"));
		for (const entry of chinese) assert.equal(entry.messages.followMain, "跟随主模型");
	});
});

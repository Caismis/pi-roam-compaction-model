import assert from "node:assert/strict";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, idOf, PI_WORKSPACE, ThingsList } from "@earendil-works/pi-roam/v1";
import {
	TEST_MODEL_PROVIDER,
	type TestHarness,
	type TestServer,
	testHarness,
	testServer,
} from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage } from "@earendil-works/pi-roam/v1/worker";
import { type HeldThing, SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import { CompactionSettingsKind } from "../contract.ts";

const SOURCE = fileURLToPath(new URL("../", import.meta.url));
let root: string;

let server: TestServer;
let harness: TestHarness;
beforeEach(async () => {
	root = await mkdtemp(join(tmpdir(), "pi-roam-compaction-model-test-"));
	await cp(SOURCE, root, {
		recursive: true,
		filter: (source) =>
			!source.includes("node_modules") && !source.includes(`${join(SOURCE, "test")}`) && !source.includes(".git"),
	});
	server = await testServer({ plugins: [root, TEST_MODEL_PROVIDER] }, context);
	harness = await testHarness(server, { plugins: [root] }, context);
});
afterEach(async () => {
	try {
		await harness?.close(context);
	} finally {
		await server?.close(context);
		await rm(root, { recursive: true, force: true });
	}
});

it("uses the configured model through a real Durable compaction task", async () => {
	const published = await harness.host.registry(SessionSettings, context);
	const session = published.value;
	assert.ok(session?.known && session.model);
	const provider = session.model.provider;
	const configured = await server.host.root(async (ctx) => {
		const listed = await ctx.get(ThingsList, {
			workspace: PI_WORKSPACE,
			kind: CompactionSettingsKind.name,
			from: "",
		});
		const rows = await listed.list.watch(ctx);
		const row = rows.value.rows.findLast((each) => !each.hidden);
		await rows.stop();
		assert.ok(row);
		const thing = idOf(CompactionSettingsKind, row);
		assert.ok(thing);
		const settings = await ctx.get(CompactionSettingsKind.contract, { workspace: PI_WORKSPACE, thing });
		await settings.setFields!(
			{ mode: "dedicated", model: { provider, model: session.model!.model, thinking: "low" }, reasons: ["manual"] },
			ctx,
		);
		return thing;
	}, context);
	await harness.held(
		configured,
		(held) => {
			const settings = (held as unknown as HeldThing<typeof CompactionSettingsKind>).ref.settings?.value;
			return settings?.mode === "dedicated" && settings.model?.provider === provider;
		},
		context,
	);

	harness.respond([fauxAssistantMessage("The main model answered.")]);
	assert.equal((await harness.ask("Keep the release checklist.", context)).status, "done");
	const { durable } = await harness.harness(context);
	const conversation = await durable.root(context);
	await conversation.configure({ compaction: { keepRecentTokens: 0 } }, context);

	harness.respond([fauxAssistantMessage("## Goal\nDedicated model wrote this summary.")]);
	const task = await conversation.compact(undefined, context);
	const settled = await durable.waitForTask(task, context);
	assert.equal(settled.state.outcome.status, "completed");
	const view = await conversation.context(context);
	// Read the wrapped user entry without depending on a UI renderer or a provider's metadata.
	const text = JSON.stringify(view.messages);
	assert.match(text, /Dedicated model wrote this summary/);
});

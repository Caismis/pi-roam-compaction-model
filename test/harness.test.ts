import assert from "node:assert/strict";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, idOf, PI_WORKSPACE, ThingsList, until } from "@earendil-works/pi-roam/v1";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import {
	ids,
	owner,
	TEST_MODEL_PROVIDER,
	type TestHarness,
	type TestServer,
	testHarness,
	testModelProvider,
	testServer,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage } from "@earendil-works/pi-roam/v1/worker";
import {
	HarnessSettings,
	type HeldThing,
	type RunSettings,
	SessionSettings,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { type CompactionSettingsFields, CompactionSettingsKind } from "../contract.ts";
import { type LoggedRequest, REQUEST_LOG } from "./fixtures/request-code/worker.ts";

const SOURCE = fileURLToPath(new URL("../", import.meta.url));
const REQUEST_CODE_FIXTURE = fileURLToPath(new URL("./fixtures/request-code", import.meta.url));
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
	server = await testServer({ plugins: [root, TEST_MODEL_PROVIDER, REQUEST_CODE_FIXTURE] }, context);
	harness = await testHarness(server, { plugins: [root, REQUEST_CODE_FIXTURE] }, context);
});
afterEach(async () => {
	try {
		await harness?.close(context);
	} finally {
		await server?.close(context);
		await rm(root, { recursive: true, force: true });
	}
});

async function setDedicated(model: Pick<ModelChoice, "provider" | "model">, thinking: ModelChoice["thinking"]) {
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
			{ mode: "dedicated", model: { provider: model.provider, model: model.model, thinking }, reasons: ["manual"] },
			ctx,
		);
		return thing;
	}, context);
	await harness.held(
		configured,
		(held) => {
			const settings = (held as unknown as HeldThing<typeof CompactionSettingsKind>).ref.settings?.value;
			return (
				settings?.mode === "dedicated" &&
				settings.model?.provider === model.provider &&
				settings.model.model === model.model &&
				settings.model.thinking === thinking
			);
		},
		context,
	);
}

it("uses the configured model through a real Durable compaction task", async () => {
	const published = await harness.host.registry(SessionSettings, context);
	const session = published.value;
	assert.ok(session?.known && session.model);
	const provider = session.model.provider;
	await setDedicated({ provider, model: session.model.model }, "low");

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

it("uses a dedicated model on another provider that is not in `api.models`", async () => {
	const by = await owner(server, context);
	const second = await testModelProvider(
		server,
		{ workspace: harness.workspace, by, script: ["unused"], name: "Second Faux" },
		context,
	);
	await harness.held(second, (held) => held.granted.has("use") || held.granted.has("authorize"), context);

	await setDedicated({ provider: second, model: ids.model("faux-thinking") }, "high");

	// `ask` waits for the agent's held things and parts to be applied and ready, so the interface part has `second`.
	harness.respond([fauxAssistantMessage("Main model answered the earlier turn.")]);
	assert.equal((await harness.ask("Earlier work on the checklist.", context)).status, "done");

	const store = globalThis as unknown as Record<string, LoggedRequest[]>;
	store[REQUEST_LOG] = [];
	const { durable } = await harness.harness(context);
	const conversation = await durable.root(context);
	await conversation.configure({ compaction: { keepRecentTokens: 0 } }, context);

	harness.respond([fauxAssistantMessage("Main model should not write this summary.")]);
	const task = await conversation.compact(undefined, context);
	const settled = await durable.waitForTask(task, context);
	assert.equal(settled.state.outcome.status, "completed");

	const view = await conversation.context(context);
	const text = JSON.stringify(view.messages);
	assert.match(text, /Summary from faux-thinking/);
	assert.doesNotMatch(text, /Main model should not write this summary/);

	const logged = store[REQUEST_LOG] ?? [];
	assert.equal(logged.length, 1);
	assert.equal(logged[0]?.id, "faux-thinking");
	assert.equal(logged[0]?.reasoning, "high");
	assert.equal(logged[0]?.cacheRetention, "none");
	assert.equal(logged[0]?.apiKey, "test");
});

async function setFields(
	fields: CompactionSettingsFields,
	heldCheck?: (settings: CompactionSettingsFields) => boolean,
) {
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
		await settings.setFields!(fields, ctx);
		return thing;
	}, context);
	if (heldCheck !== undefined) {
		await harness.held(
			configured,
			(held) => {
				const settings = (held as unknown as HeldThing<typeof CompactionSettingsKind>).ref.settings?.value;
				return settings !== undefined && heldCheck(settings);
			},
			context,
		);
	}
}

it("contributes custom threshold policy for the main model and restores native policy when disabled", async () => {
	const published = await harness.host.registry(SessionSettings, context);
	const session = published.value;
	assert.ok(session?.known && session.model);
	const model = session.model;
	const mainKey = `${model.provider}/${model.model}`;
	const runSettings = await harness.host.registry(HarnessSettings, context);
	assert.equal(runSettings.value.compaction, undefined);

	// Percentage lower: 25% of faux's 128,000 window = 32,000 < 50,000 -> reserve 96,000.
	await setFields({ customThreshold: { enabled: true, tokens: 50_000, percent: 25 } });
	const percentPolicy = await until(
		runSettings,
		(value) => value.compaction?.modelOverrides?.[mainKey]?.reserveTokens === 96_000,
		within("percent-lower override", context),
	);
	const percentOverrides = percentPolicy.compaction?.modelOverrides ?? {};
	assert.deepEqual(Object.keys(percentOverrides), [mainKey]);
	assert.deepEqual(percentOverrides[mainKey], { reserveTokens: 96_000, backgroundTokens: 0 });

	// Fixed tokens lower: 10,000 < 50% of 128,000 (64,000) -> reserve 118,000.
	await setFields({ customThreshold: { enabled: true, tokens: 10_000, percent: 50 } });
	await until(
		runSettings,
		(value) => value.compaction?.modelOverrides?.[mainKey]?.reserveTokens === 118_000,
		within("tokens-lower override", context),
	);

	// Disabled: no `compaction` field contributed at all.
	await setFields({ customThreshold: { enabled: false, tokens: 10_000, percent: 50 } });
	await until(runSettings, (value) => value.compaction === undefined, within("override cleared", context));
});

it("triggers compaction automatically at the custom threshold, with dedicated summary when enabled", async () => {
	const by = await owner(server, context);
	const second = await testModelProvider(
		server,
		{ workspace: harness.workspace, by, script: ["unused"], name: "Second Faux" },
		context,
	);
	await harness.held(second, (held) => held.granted.has("use") || held.granted.has("authorize"), context);

	const published = await harness.host.registry(SessionSettings, context);
	const session = published.value;
	assert.ok(session?.known && session.model);
	const model = session.model;
	const mainKey = `${model.provider}/${model.model}`;
	const runSettings = await harness.host.registry(HarnessSettings, context);

	await setFields(
		{
			mode: "dedicated",
			model: { provider: second, model: ids.model("faux-thinking"), thinking: "high" },
			reasons: ["threshold"],
			customThreshold: { enabled: true, tokens: 3_000, percent: 50 },
		},
		(settings) =>
			settings.customThreshold?.enabled === true &&
			settings.reasons?.includes("threshold") === true &&
			settings.model?.provider === second &&
			settings.model?.model === ids.model("faux-thinking"),
	);
	await until(
		runSettings,
		(value: RunSettings) => value.compaction?.modelOverrides?.[mainKey]?.reserveTokens === 125_000,
		within("custom threshold policy applied", context),
	);

	const { durable } = await harness.harness(context);
	const conversation = await durable.root(context);
	// Conversation's keepRecentTokens stays respected (not overridden by our modelOverrides).
	await conversation.configure({ compaction: { keepRecentTokens: 200 } }, context);

	// Below 3,000 tokens: no threshold compaction.
	harness.respond([fauxAssistantMessage("Early answer about the checklist.")]);
	assert.equal((await harness.ask("Short first question.", context)).status, "done");
	const before = await conversation.context(context);
	assert.equal(before.head, undefined);

	// Past 3,000 tokens: native prepare starts a threshold compaction before sending the turn's request,
	// and routeCompaction routes its summary to faux-thinking (`reason: "threshold"`).
	const store = globalThis as unknown as Record<string, LoggedRequest[]>;
	store[REQUEST_LOG] = [];
	harness.respond([fauxAssistantMessage("Main answer after threshold compaction.")]);
	const longMessage = "Release checklist item alpha beta gamma delta. ".repeat(2_500);
	assert.equal((await harness.ask(longMessage, context)).status, "done");

	const after = await conversation.context(context);
	assert.notEqual(after.head, undefined);
	const text = JSON.stringify(after.messages);
	assert.match(text, /Summary from faux-thinking/);
	assert.match(text, /Main answer after threshold compaction\./);

	const logged = store[REQUEST_LOG] ?? [];
	assert.equal(logged.length, 1);
	assert.equal(logged[0]?.id, "faux-thinking");
	assert.equal(logged[0]?.reasoning, "high");
	assert.equal(logged[0]?.cacheRetention, "none");
});

it("falls back to the main model when a non-in-use dedicated model is not offered", async () => {
	const published = await harness.host.registry(SessionSettings, context);
	const session = published.value;
	assert.ok(session?.known && session.model);
	const provider = session.model.provider;

	await setDedicated({ provider, model: ids.model("no-such-model") }, "off");

	harness.respond([fauxAssistantMessage("Main model answered.")]);
	assert.equal((await harness.ask("Keep the release checklist.", context)).status, "done");
	const { durable } = await harness.harness(context);
	const conversation = await durable.root(context);
	await conversation.configure({ compaction: { keepRecentTokens: 0 } }, context);

	const store = globalThis as unknown as Record<string, LoggedRequest[]>;
	store[REQUEST_LOG] = [];
	harness.respond([fauxAssistantMessage("Main model fallback summary.")]);
	const task = await conversation.compact(undefined, context);
	const settled = await durable.waitForTask(task, context);
	assert.equal(settled.state.outcome.status, "completed");

	const view = await conversation.context(context);
	assert.match(JSON.stringify(view.messages), /Main model fallback summary/);
	assert.deepEqual(store[REQUEST_LOG], []);
});

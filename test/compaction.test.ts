import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context, withCancel } from "@earendil-works/pi-roam/v1";
import type { ModelId, ProviderId } from "@earendil-works/pi-roam/v1/providers";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import {
	createModels,
	fauxAssistantMessage,
	fauxProvider,
	fauxText,
	fauxToolCall,
	type HookApi,
	type Message,
	type Models,
	type SimpleStreamOptions,
	type TranscriptContext,
} from "@earendil-works/pi-roam/v1/worker";
import { type CompactionInput, routeCompaction, serializeConversation, summaryMessages } from "../compaction.ts";
import type { CompactionSettings } from "../contract.ts";

const asProvider = (id: string) => id as ProviderId;
const CHOICE = { provider: asProvider("faux"), model: ids.model("dedicated"), thinking: "low" } as const;
const DEDICATED: CompactionSettings = {
	mode: "dedicated",
	model: CHOICE,
	reasons: ["manual", "threshold", "overflow"],
};
const INPUT = compaction("manual");

function compaction(reason: CompactionInput["reason"], instructions?: string): CompactionInput {
	return {
		reason,
		messages: [{ role: "user", content: "Remember the release checklist.", timestamp: 1 }],
		entries: [],
		firstKept: ids.entry(1),
		...(instructions === undefined ? {} : { instructions }),
	} as CompactionInput;
}

function harness(
	respond: (faux: ReturnType<typeof fauxProvider>) => void = (faux) =>
		faux.setResponses([fauxAssistantMessage("Dedicated summary")]),
	main: { provider: ProviderId; modelId: ModelId; thinkingLevel?: "off" | "low" } = {
		provider: asProvider("main-provider"),
		modelId: ids.model("main-model"),
		thinkingLevel: "off",
	},
) {
	const faux = fauxProvider({ models: [{ id: "dedicated", reasoning: true, maxTokens: 20_000 }] });
	const models = createModels();
	models.setProvider(faux.provider);
	respond(faux);
	const api = {
		models,
		agent: async () => ({ model: main, thinkingLevel: main.thinkingLevel ?? "off" }),
	} as unknown as HookApi;
	return { api, faux, models };
}

describe("routeCompaction", () => {
	it("does nothing in follow-main mode", async () => {
		const { api, faux } = harness();
		assert.equal(await routeCompaction(INPUT, api, context, { ...DEDICATED, mode: "follow-main" }), undefined);
		assert.equal(faux.state.callCount, 0);
	});

	it("does nothing without a model or for an excluded reason", async () => {
		const { api, faux } = harness();
		assert.equal(await routeCompaction(INPUT, api, context, { ...DEDICATED, model: null }), undefined);
		assert.equal(
			await routeCompaction(compaction("overflow"), api, context, { ...DEDICATED, reasons: ["manual"] }),
			undefined,
		);
		assert.equal(faux.state.callCount, 0);
	});

	it("falls back when the configured model is absent", async () => {
		const { api, faux } = harness();
		const warnings: string[] = [];
		const result = await routeCompaction(
			INPUT,
			api,
			context,
			{ ...DEDICATED, model: { ...CHOICE, model: ids.model("gone") } },
			(message) => warnings.push(message),
		);
		assert.equal(result, undefined);
		assert.equal(faux.state.callCount, 0);
		assert.match(warnings[0] ?? "", /unavailable/);
	});

	it("leaves an identical model and thinking level to native compaction", async () => {
		const { api, faux } = harness(undefined, {
			provider: asProvider("faux"),
			modelId: ids.model("dedicated"),
			thinkingLevel: "low",
		});
		assert.equal(await routeCompaction(INPUT, api, context, DEDICATED), undefined);
		assert.equal(faux.state.callCount, 0);
	});

	it("summarizes with the selected model, thinking level, native prompt, and focus instructions", async () => {
		let received: { context: TranscriptContext; options: SimpleStreamOptions | undefined } | undefined;
		const { api, faux } = harness((faux) =>
			faux.setResponses([
				(transcript, options) => {
					received = { context: transcript, options };
					return fauxAssistantMessage("  Dedicated summary  ");
				},
			]),
		);
		const result = await routeCompaction(compaction("manual", "Keep exact commands"), api, context, DEDICATED);
		assert.deepEqual(result, { kind: "summary", summary: "Dedicated summary" });
		assert.equal(faux.state.callCount, 1);
		assert.equal(received?.options?.reasoning, "low");
		assert.equal(received?.options?.cacheRetention, "none");
		assert.equal(received?.options?.maxTokens, 13_107);
		assert.equal(received?.context.messages[0]?.role, "system");
		const prompt = received?.context.messages[1];
		assert.equal(prompt?.role, "user");
		const text = prompt?.role === "user" && typeof prompt.content !== "string" ? prompt.content[0] : undefined;
		assert.equal(text?.type, "text");
		if (text?.type === "text") {
			assert.match(text.text, /Remember the release checklist/);
			assert.match(text.text, /Additional focus: Keep exact commands/);
			assert.match(text.text, /## Critical Context/);
		}
	});

	it("uses the same model directly when only its thinking level differs", async () => {
		const { api, faux } = harness(undefined, {
			provider: asProvider("faux"),
			modelId: ids.model("dedicated"),
			thinkingLevel: "off",
		});
		assert.deepEqual(await routeCompaction(INPUT, api, context, DEDICATED), {
			kind: "summary",
			summary: "Dedicated summary",
		});
		assert.equal(faux.state.callCount, 1);
	});

	for (const [name, message] of [
		["an empty answer", fauxAssistantMessage("")],
		["a tool call", fauxAssistantMessage([fauxToolCall("bash", { command: "true" })], { stopReason: "toolUse" })],
		["a truncated answer", fauxAssistantMessage("Incomplete", { stopReason: "length" })],
		["a provider error", fauxAssistantMessage("", { stopReason: "error", errorMessage: "unavailable" })],
	] as const) {
		it(`falls back after ${name}`, async () => {
			const { api } = harness((faux) => faux.setResponses([message]));
			const warnings: string[] = [];
			assert.equal(
				await routeCompaction(INPUT, api, context, DEDICATED, (warning) => warnings.push(warning)),
				undefined,
			);
			assert.match(warnings[0] ?? "", /no valid summary/);
		});
	}

	it("falls back when the request throws", async () => {
		const { api } = harness();
		const throwingModels = {
			getModel: api.models.getModel.bind(api.models),
			completeSimple: async () => {
				throw new Error("connection refused");
			},
		} as unknown as Models;
		const throwingApi = { models: throwingModels, agent: api.agent } as unknown as HookApi;
		const warnings: string[] = [];
		assert.equal(
			await routeCompaction(INPUT, throwingApi, context, DEDICATED, (warning) => warnings.push(warning)),
			undefined,
		);
		assert.match(warnings[0] ?? "", /connection refused/);
	});

	it("does not fall back after cancellation", async () => {
		const spell = withCancel(context);
		const { api } = harness((faux) =>
			faux.setResponses([
				() => {
					spell.cancel(new Error("stopped by test"));
					throw new Error("stopped by test");
				},
			]),
		);
		const warnings: string[] = [];
		await assert.rejects(
			routeCompaction(INPUT, api, spell.context, DEDICATED, (warning) => warnings.push(warning)),
			/stopped by test/,
		);
		assert.deepEqual(warnings, []);
	});

	it("warns unavailable when a non-in-use model's provider is not held with Use", async () => {
		const { api, faux } = harness();
		const settings = { ...DEDICATED, model: { ...CHOICE, model: ids.model("not-in-use") } };
		const warnings: string[] = [];
		const deps = {
			workspace: () => ids.workspace("ws") as never,
			provider: () => undefined,
			code: () => undefined,
		};
		const result = await routeCompaction(INPUT, api, context, settings, (message) => warnings.push(message), deps);
		assert.equal(result, undefined);
		assert.equal(faux.state.callCount, 0);
		assert.match(warnings[0] ?? "", /unavailable/);
	});

	it("falls back when a non-in-use model's request code fails to load", async () => {
		const { api, faux } = harness();
		const settings = { ...DEDICATED, model: { ...CHOICE, model: ids.model("not-in-use") } };
		const warnings: string[] = [];
		const held = {
			thing: CHOICE.provider,
			kind: "test.provider" as never,
			granted: new Set(["use"]),
			ref: { authorize: async () => ({ auth: {} }) },
		} as never;
		const deps = {
			workspace: () => ids.workspace("ws") as never,
			provider: () => held,
			code: () =>
				({
					kind: "test.provider",
					load: async () => {
						throw new Error("request code load failed");
					},
				}) as never,
		};
		const result = await routeCompaction(INPUT, api, context, settings, (message) => warnings.push(message), deps);
		assert.equal(result, undefined);
		assert.equal(faux.state.callCount, 0);
		assert.match(warnings[0] ?? "", /failed; using the main model\. request code load failed/);
	});
});

describe("native transcript shape", () => {
	it("serializes visible text, tool calls, and bounded tool results", () => {
		const messages: Message[] = [
			{ role: "user", content: "Ship it", timestamp: 1 },
			fauxAssistantMessage([fauxText("Checking"), fauxToolCall("bash", { command: "npm test" })], {
				stopReason: "toolUse",
			}),
			{
				role: "toolResult",
				toolCallId: "call",
				toolName: "bash",
				content: [{ type: "text", text: "x".repeat(2001) }],
				isError: false,
				timestamp: 3,
			},
		];
		const text = serializeConversation(messages);
		assert.match(text, /\[User\]: Ship it/);
		assert.match(text, /\[Assistant tool calls\]: bash\(command="npm test"\)/);
		assert.match(text, /1 more characters truncated/);
		const summary = summaryMessages({ messages, instructions: undefined });
		assert.equal(summary.length, 2);
	});
});

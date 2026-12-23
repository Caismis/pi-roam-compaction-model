// Dedicated-model summarization. Range selection, summary placement, and fallback are Durable's native compaction flow.

import type { Context } from "@earendil-works/pi-roam/v1";
import type { AssistantMessage, CompactionHooks, HookApi, Message } from "@earendil-works/pi-roam/v1/worker";
import type { CompactionSettings } from "./contract.ts";
import {
	completeDedicated,
	type DedicatedDeps,
	DedicatedUnavailableError,
	summaryMaxTokens,
} from "./dedicated-models.ts";

export type CompactionInput = Parameters<CompactionHooks["beforeCompact"]>[0];
export type CompactionDecision = { readonly kind: "summary"; readonly summary: string } | undefined;
export type WarningSink = (message: string) => void;

// Keep these prompts and transcript serialization aligned with Durable's native compaction; neither is exported through Roam's worker API.
const SUMMARIZATION_SYSTEM_PROMPT = `You are a context summarization assistant. Your task is to read a conversation between a user and an AI assistant, then produce a structured summary following the exact format specified.

Do NOT continue the conversation. Do NOT respond to any questions in the conversation. ONLY output the structured summary.`;

const SUMMARIZATION_PROMPT = `The messages above are a conversation to summarize. Create a structured context checkpoint summary that another LLM will use to continue the work. If the conversation starts with an earlier summary, preserve its information and fold the newer messages into it.

Use this EXACT format:

## Goal
[What is the user trying to accomplish? Can be multiple items if the session covers different tasks.]

## Constraints & Preferences
- [Any constraints, preferences, or requirements mentioned by user]
- [Or "(none)" if none were mentioned]

## Progress
### Done
- [x] [Completed tasks/changes]

### In Progress
- [ ] [Current work]

### Blocked
- [Issues preventing progress, if any]

## Key Decisions
- **[Decision]**: [Brief rationale]

## Next Steps
1. [Ordered list of what should happen next]

## Critical Context
- [Any data, examples, or references needed to continue]
- [Or "(none)" if not applicable]

Keep each section concise. Preserve exact file paths, function names, and error messages.`;

/** Routes one native compaction according to `settings`; `undefined` hands it back to Durable and its main model. */
export async function routeCompaction(
	compaction: CompactionInput,
	api: HookApi,
	context: Context,
	settings: CompactionSettings,
	warn: WarningSink = (message) => console.warn(`[pi-roam-compaction-model] ${message}`),
	dedicated?: DedicatedDeps,
): Promise<CompactionDecision> {
	const choice = settings.model;
	if (settings.mode !== "dedicated" || choice === null || !settings.reasons.includes(compaction.reason))
		return undefined;
	const agent = await api.agent(context);
	if (
		agent.model?.provider === choice.provider &&
		agent.model.modelId === choice.model &&
		(agent.thinkingLevel ?? "off") === choice.thinking
	)
		return undefined;

	const messages = summaryMessages(compaction);
	try {
		const selected = api.models.getModel(choice.provider, choice.model);
		const message =
			selected !== undefined
				? await api.models.completeSimple(
						selected,
						{ messages },
						{
							cacheRetention: "none",
							maxTokens: summaryMaxTokens(selected),
							signal: context.abortSignal,
							...(choice.thinking === "off" ? {} : { reasoning: choice.thinking }),
						},
					)
				: dedicated !== undefined
					? await completeDedicated(choice, messages, context, dedicated)
					: undefined;
		if (message === undefined) {
			warn(`Dedicated compaction model ${choice.provider}/${choice.model} is unavailable; using the main model.`);
			return undefined;
		}
		context.abortSignal?.throwIfAborted();
		const summary = summaryText(message);
		if (summary === undefined) {
			warn(
				`Dedicated compaction model ${choice.provider}/${choice.model} returned no valid summary; using the main model.`,
			);
			return undefined;
		}
		return { kind: "summary", summary };
	} catch (error) {
		// Cancellation belongs to the compaction, not to model availability: never start a second request after Stop.
		if (context.abortSignal?.aborted === true) throw error;
		if (error instanceof DedicatedUnavailableError) {
			warn(
				`Dedicated compaction model ${choice.provider}/${choice.model} is unavailable (${error.message}); using the main model.`,
			);
		} else {
			warn(
				`Dedicated compaction model ${choice.provider}/${choice.model} failed; using the main model. ${
					error instanceof Error ? error.message : String(error)
				}`,
			);
		}
		return undefined;
	}
}

/** The same transcript and focus-instruction shape as Durable's native summarizer. */
export function summaryMessages(compaction: Pick<CompactionInput, "messages" | "instructions">): Message[] {
	const focus = compaction.instructions === undefined ? "" : `\n\nAdditional focus: ${compaction.instructions}`;
	const now = Date.now();
	return [
		{ role: "system", content: SUMMARIZATION_SYSTEM_PROMPT, timestamp: now },
		{
			role: "user",
			content: [
				{
					type: "text",
					text: `<conversation>\n${serializeConversation(compaction.messages)}\n</conversation>\n\n${SUMMARIZATION_PROMPT}${focus}`,
				},
			],
			timestamp: now,
		},
	];
}

/** Durable's plain-text transcript serialization, mirrored for the dedicated request. */
export function serializeConversation(messages: readonly Message[]): string {
	const parts: string[] = [];
	for (const message of messages) {
		if (message.role === "user") {
			const text = contentText(message.content);
			if (text.length > 0) parts.push(`[User]: ${text}`);
		} else if (message.role === "assistant") {
			const text = message.content.flatMap((content) => (content.type === "text" ? [content.text] : []));
			const calls = message.content.flatMap((content) =>
				content.type === "toolCall"
					? [
							`${content.name}(${Object.entries(content.arguments)
								.map(([key, value]) => `${key}=${JSON.stringify(value)}`)
								.join(", ")})`,
						]
					: [],
			);
			if (text.length > 0) parts.push(`[Assistant]: ${text.join("\n")}`);
			if (calls.length > 0) parts.push(`[Assistant tool calls]: ${calls.join("; ")}`);
		} else if (message.role === "toolResult") {
			const text = contentText(message.content);
			if (text.length > 0) parts.push(`[Tool result]: ${truncate(text, 2000)}`);
		}
	}
	return parts.join("\n\n");
}

function contentText(
	content: Extract<Message, { role: "user" }>["content"] | Extract<Message, { role: "toolResult" }>["content"],
): string {
	if (typeof content === "string") return content;
	return content
		.flatMap((block) => (block.type === "text" && block.text !== undefined ? [block.text] : []))
		.join("\n");
}

function truncate(text: string, maxChars: number): string {
	if (text.length <= maxChars) return text;
	return `${text.slice(0, maxChars)}\n\n[... ${text.length - maxChars} more characters truncated]`;
}

/** A clean text-only stop is a summary; truncation, tool calls, errors, and empty answers fall back. */
function summaryText(message: AssistantMessage): string | undefined {
	if (message.stopReason !== "stop" || message.content.some((content) => content.type === "toolCall"))
		return undefined;
	const text = message.content
		.flatMap((content) => (content.type === "text" ? [content.text] : []))
		.join("\n")
		.trim();
	return text.length === 0 ? undefined : text;
}

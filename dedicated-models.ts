// A chat model outside the session's `Models` in use: resolved through the worker's held model providers (with Use),
// `WorkerDefinitions` (the model's definition and, for the providers plugin's kinds, its bound revision) and
// `ModelProviderCode` (the kind's request code), authorized per request on the held provider. Requests go out with
// cache retention "none", as a compaction's do.

import {
	type Context,
	type KindName,
	PluginError,
	until,
	type WorkspaceId,
	withCancel,
} from "@earendil-works/pi-roam/v1";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import {
	type ModelProvider,
	type ProviderId,
	type RequestAuth,
	SessionModels,
} from "@earendil-works/pi-roam/v1/providers";
import {
	type AnyModel,
	type Api,
	type AssistantMessage,
	anthropicMessagesApi,
	chord,
	DEFAULT_COMPACTION_POLICY,
	googleGenerativeAIApi,
	isModelType,
	lazyStream,
	type Message,
	type Model,
	mergeHeaders,
	mistralConversationsApi,
	normalizeContext,
	openAICompletionsApi,
	openAIResponsesApi,
	type Provider,
	type ProviderHeaders,
	type ProviderStreams,
	type SimpleStreamOptions,
	type TranscriptContext,
} from "@earendil-works/pi-roam/v1/worker";
import type { InterfaceHeld } from "@earendil-works/pi-roam/v1/worker/harness";
import type { ModelProviderRequests } from "@earendil-works/pi-roam/v1/worker/providers";
import { WorkerDefinitions } from "./worker-definitions.ts";

/** The providers plugin's refusal of a provider or model its agents may not use here (`own.ts`, not re-exported). */
const NOT_OFFERED = "pi.providers.not-offered";
/** The server refuses auth bound to a definition that moved meanwhile (`ModelProvider`'s `authorize`). */
const STALE = "pi.providers.stale";

/** The dedicated model cannot be used here (not held with Use, no request code, or not offered); fall back to main. */
export class DedicatedUnavailableError extends Error {}

/** Where `completeDedicated` finds what it needs on this worker; each getter reads the live value at the call. */
export type DedicatedDeps = {
	readonly workspace: () => WorkspaceId;
	readonly provider: (provider: ProviderId) => InterfaceHeld<typeof ModelProvider> | undefined;
	readonly code: (kind: KindName) => ModelProviderRequests | undefined;
};

/** The loaded request code of each `ModelProviderCode` entry, loaded once (a failed load is tried again). */
const LOADED = new WeakMap<ModelProviderRequests, Promise<Provider>>();
/** pi-ai's request code of each API a bound model uses when its provider's own code doesn't stream it. */
const API_STREAMS = new Map<Api, ProviderStreams>();

/** Request code `entry` loads, once per contribution object. */
function loadCode(entry: ModelProviderRequests): Promise<Provider> {
	let loading = LOADED.get(entry);
	if (loading === undefined) {
		loading = entry.load();
		LOADED.set(entry, loading);
		loading.catch(() => {
			if (LOADED.get(entry) === loading) LOADED.delete(entry);
		});
	}
	return loading;
}

/** The request code of API `api` for a bound model whose provider's code doesn't stream it (`undefined`: none). */
function streamsOf(api: Api): ProviderStreams | undefined {
	const known = API_STREAMS.get(api);
	if (known !== undefined) return known;
	const make =
		api === "openai-completions"
			? openAICompletionsApi
			: api === "openai-responses"
				? openAIResponsesApi
				: api === "anthropic-messages"
					? anthropicMessagesApi
					: api === "google-generative-ai"
						? googleGenerativeAIApi
						: api === "mistral-conversations"
							? mistralConversationsApi
							: undefined;
	if (make === undefined) return undefined;
	const made = make();
	API_STREAMS.set(api, made);
	return made;
}

/** The chat APIs `code` streams (its declared ones and its models'). */
function apisOf(code: Provider): ReadonlySet<Api> {
	return new Set([...(code.chatApis ?? []), ...code.getModels().map((model) => model.api)]);
}

/** Durable's native summary token budget for a model. */
export function summaryMaxTokens(model: Pick<Model<Api>, "maxTokens">): number {
	const nativeBudget = Math.floor(0.8 * DEFAULT_COMPACTION_POLICY.reserveTokens);
	return model.maxTokens > 0 ? Math.min(nativeBudget, model.maxTokens) : nativeBudget;
}

/** A model's definition fetched for a call: bound with its revision and catalog headers, or plain. */
type Fetched =
	| { readonly kind: "plain"; readonly model: Model<Api> }
	| {
			readonly kind: "bound";
			readonly model: Model<Api>;
			readonly headers: ProviderHeaders | undefined;
			readonly revision: string;
	  };

/** `found` from `WorkerDefinitions.definition` as a chat model under model provider `provider`. */
function fetchedOf(
	found:
		| { readonly kind: "bound"; readonly definition: unknown; readonly revision: string }
		| { readonly kind: "plain"; readonly definition: unknown },
	provider: ProviderId,
): Fetched {
	const raw = found.definition as AnyModel;
	if (raw === null || typeof raw !== "object" || !isModelType(raw, "chat"))
		throw new DedicatedUnavailableError(`${provider} model is not a chat model`);
	if (found.kind === "plain") {
		const model = { ...(found.definition as Model<Api>), provider };
		return { kind: "plain", model };
	}
	const { headers, ...rest } = found.definition as Model<Api> & {
		readonly headers?: ProviderHeaders;
	};
	return { kind: "bound", model: { ...rest, provider } as Model<Api>, headers, revision: found.revision };
}

/**
 * Summarizes `messages` with `choice`'s model through its held model provider. Throws `DedicatedUnavailableError`
 * when the model is not usable here; other failures reject as they happened (the caller falls back to the main model).
 */
export async function completeDedicated(
	choice: ModelChoice,
	messages: Message[],
	context: Context,
	deps: DedicatedDeps,
): Promise<AssistantMessage> {
	const held = deps.provider(choice.provider);
	if (held === undefined || !held.granted.has("use") || held.ref.authorize === undefined)
		throw new DedicatedUnavailableError(`model provider ${choice.provider} is not held with Use`);
	const entry = deps.code(held.kind);
	if (entry === undefined)
		throw new DedicatedUnavailableError(`model provider kind ${held.kind} has no request code here`);
	const workspace = deps.workspace();
	const code = await loadCode(entry);
	const authorize = held.ref.authorize.bind(held.ref);
	const transcript = normalizeContext({ messages });

	return chord(async (ctx) => {
		// `WorkerDefinitions` reads the server model set's current rows; until it is complete, a listed provider or one of
		// its rows may not have landed yet (a provider just added, or a freshly started session).
		const listed = await ctx.get(SessionModels, { workspace, agents: "own" });
		if (listed.complete.value !== true) {
			const { context: waitContext, cancel } = withCancel(ctx);
			const timer = setTimeout(() => cancel(new Error("timed out")), 10_000);
			try {
				await until(listed.complete, (complete) => complete === true, waitContext);
			} catch (error) {
				context.abortSignal?.throwIfAborted();
				throw new DedicatedUnavailableError(
					`session model list is still loading (${error instanceof Error ? error.message : String(error)})`,
				);
			} finally {
				clearTimeout(timer);
				cancel();
			}
		}
		const refs = await ctx.get(WorkerDefinitions, { workspace });
		const definition = refs.definition;
		if (definition === undefined)
			throw new DedicatedUnavailableError("model definitions are not granted to this worker");
		const fetch = async (): Promise<Fetched> => {
			try {
				return fetchedOf(
					await definition({ provider: choice.provider, model: choice.model }, ctx),
					choice.provider,
				);
			} catch (error) {
				if (error instanceof PluginError && error.code === NOT_OFFERED)
					throw new DedicatedUnavailableError(error.message);
				throw error;
			}
		};
		let found = await fetch();

		const ask = (args: { model?: ModelChoice["model"]; revision?: string }) => authorize(args, ctx);

		if (found.kind === "plain") {
			const auth = await ask({});
			const secrets = secretsOf(auth);
			const sent: Model<Api> = {
				...found.model,
				baseUrl: auth.auth.baseUrl ?? found.model.baseUrl,
				provider: code.id,
			};
			const options: SimpleStreamOptions = {
				cacheRetention: "none",
				maxTokens: summaryMaxTokens(found.model),
				signal: context.abortSignal ?? ctx.abortSignal,
				...(choice.thinking === "off" ? {} : { reasoning: choice.thinking }),
				apiKey: auth.auth.apiKey,
				headers: mergeHeaders(auth.auth.headers, found.model.headers),
				...(auth.env === undefined ? {} : { env: auth.env }),
			};
			return run(code, sent, transcript, options, secrets);
		}

		// Bound to its definition's revision; on `stale`, fetch once more with the newer definition and retry once.
		const boundOf = (value: Fetched): Extract<Fetched, { kind: "bound" }> => {
			if (value.kind !== "bound") throw new DedicatedUnavailableError("model is no longer bound");
			return value;
		};
		let current = boundOf(found);
		let auth: RequestAuth;
		try {
			auth = await ask({ model: choice.model, revision: current.revision });
		} catch (error) {
			if (!(error instanceof PluginError) || error.code !== STALE) throw error;
			found = await fetch();
			current = boundOf(found);
			auth = await ask({ model: choice.model, revision: current.revision });
		}
		const secrets = secretsOf(auth);
		const streams = apisOf(code).has(current.model.api) ? code : streamsOf(current.model.api);
		if (streams === undefined)
			throw new DedicatedUnavailableError(`${held.kind} has no request code for API ${current.model.api}`);
		const sent: Model<Api> = {
			...current.model,
			baseUrl: auth.auth.baseUrl ?? current.model.baseUrl,
			provider: code.id,
		};
		const options: SimpleStreamOptions = {
			cacheRetention: "none",
			maxTokens: summaryMaxTokens(current.model),
			signal: context.abortSignal ?? ctx.abortSignal,
			...(choice.thinking === "off" ? {} : { reasoning: choice.thinking }),
			apiKey: auth.auth.apiKey,
			headers: mergeHeaders(mergeHeaders(current.headers, auth.auth.headers), undefined),
			...(auth.env === undefined ? {} : { env: auth.env }),
		};
		return run(streams, sent, transcript, options, secrets);
	}, context);
}

/** Runs `code.streamSimple` with `options`, cleaning its error texts of `secrets`. */
async function run(
	code: ProviderStreams,
	model: Model<Api>,
	context: TranscriptContext,
	options: SimpleStreamOptions,
	secrets: Secrets,
): Promise<AssistantMessage> {
	try {
		const message = await lazyStream(
			model,
			async () => code.streamSimple(model, context, options),
			undefined,
			options.signal,
		).result();
		return message.errorMessage === undefined
			? message
			: { ...message, errorMessage: redact(message.errorMessage, secrets) };
	} catch (error) {
		throw new Error(redact(error instanceof Error ? error.message : String(error), secrets));
	}
}

/** The key and header values of `auth` (`held-provider.ts`'s rule for what a secret is). */
type Secrets = { readonly values: readonly string[]; readonly unsafe: boolean };

function secretsOf(auth: RequestAuth): Secrets {
	const given = [
		...(auth.auth.apiKey === undefined ? [] : [auth.auth.apiKey]),
		...Object.values(auth.auth.headers ?? {}).filter((value): value is string => typeof value === "string"),
	];
	const values = new Set<string>();
	let unsafe = false;
	for (const value of given) {
		for (const form of [value, value.trim()]) {
			if (form.length < 4) unsafe = true;
			else values.add(form);
		}
	}
	return { values: [...values].sort((a, b) => b.length - a.length), unsafe };
}

function redact(text: string, secrets: Secrets): string {
	if (secrets.unsafe) return "The provider refused the request.";
	let clean = text;
	for (const value of secrets.values) clean = clean.replaceAll(value, "[redacted]");
	return clean;
}

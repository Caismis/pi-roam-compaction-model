import { defineFacet, type KindName, type TableItem } from "@earendil-works/pi-roam/v1";
import {
	fauxAssistantMessage,
	fauxProvider,
	type Provider,
	type SimpleStreamOptions,
} from "@earendil-works/pi-roam/v1/worker";
import { ModelProviderCode, type ModelProviderRequests } from "@earendil-works/pi-roam/v1/worker/providers";

/** `globalThis` key the test reads the fixture provider's requests from. */
export const REQUEST_LOG = "__compactionModelTestRequests";

export type LoggedRequest = {
	readonly id: string;
	readonly provider: string;
	readonly baseUrl: string;
	readonly reasoning: unknown;
	readonly cacheRetention: unknown;
	readonly apiKey: string | undefined;
};

export default defineFacet((host, self) => {
	host.serve(ModelProviderCode, {
		compose: (table) => {
			const byKind = new Map<KindName, TableItem<ModelProviderRequests>>();
			for (const { value, plugin } of table) {
				for (const entry of value) {
					if (!byKind.has(entry.kind)) byKind.set(entry.kind, { value: entry, plugin });
				}
			}
			return byKind;
		},
	});
	self.contribute(ModelProviderCode, [
		{
			kind: "pi.test-model-provider.faux" as KindName,
			load: async () => provider(),
		},
	]);
});

function provider(): Provider {
	const faux = fauxProvider({ models: [{ id: "faux-1" }, { id: "faux-thinking", reasoning: true }] });
	return {
		...faux.provider,
		streamSimple: (model, context, options) => {
			const store = globalThis as unknown as Record<string, LoggedRequest[]>;
			let log = store[REQUEST_LOG];
			if (log === undefined) {
				log = [];
				store[REQUEST_LOG] = log;
			}
			log.push({
				id: model.id,
				provider: model.provider,
				baseUrl: model.baseUrl,
				reasoning: (options as SimpleStreamOptions | undefined)?.reasoning,
				cacheRetention: options?.cacheRetention,
				apiKey: options?.apiKey,
			});
			faux.setResponses([fauxAssistantMessage(`## Goal\nSummary from ${model.id}`)]);
			return faux.provider.streamSimple(model, context, options);
		},
	};
}

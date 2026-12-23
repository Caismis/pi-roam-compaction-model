// Read-only client declaration of Pi's versioned provider-catalog remote. It is not re-exported by /v1/web/providers.
// Unlike SessionModels, this catalog is explicitly available to any signed-in person and has no session admission rule.

import { listOf, obj, plugin, Server, str } from "@earendil-works/pi-roam/v1";
import { ModelInfo, ModelsRefreshedAt, ProviderId } from "@earendil-works/pi-roam/v1/providers";

const providersPlugin = plugin("pi.providers");

export const ModelProviderModels = providersPlugin.remote("model-provider-models", {
	version: 1,
	params: { provider: ProviderId },
	hostAddress: () => Server(),
	admission: obj({}),
	state: {
		providerName: str(),
		refreshedAt: ModelsRefreshedAt,
		defined: str(),
		models: listOf(ModelInfo),
	},
});

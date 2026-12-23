// Read-only client declaration of Pi's versioned worker-definitions remote. It is not re-exported by
// /v1/worker/providers. A session's worker uses it to fetch a model's definition: bound with the revision a request of
// it is authorized for (the providers plugin's own kinds), or plain (another plugin's kind), under the same Use rule as
// SessionModels.definition. It hands out definitions, never auth.

import { lit, method, obj, plugin, Server, str, union, unknown, WorkspaceId } from "@earendil-works/pi-roam/v1";
import { ModelId, ProviderId } from "@earendil-works/pi-roam/v1/providers";

const providersPlugin = plugin("pi.providers");

export const WorkerDefinitions = providersPlugin.remote("worker-definitions", {
	version: 1,
	params: { workspace: WorkspaceId },
	hostAddress: () => Server(),
	admission: obj({}),
	state: {},
	methods: {
		definition: method(
			obj({ provider: ProviderId, model: ModelId }),
			union([
				obj({ kind: lit("bound"), definition: unknown(), revision: str() }),
				obj({ kind: lit("plain"), definition: unknown() }),
			]),
		),
	},
	ticks: { worker: { gives: ["definition"] } },
});

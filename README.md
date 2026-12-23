# Compaction Model

A native Pi Roam plugin that routes context compaction to a dedicated model and automatically falls back to the active conversation model when necessary.

## Features

- **Follow main model**: leaves Pi Roam's native compaction flow untouched.
- **Dedicated model**: uses Pi's model picker and an independent thinking level for summarization.
- **Automatic fallback**: returns control to native compaction when the selected model is missing, authentication fails, the request fails, or the response is not a valid text summary.
- **Trigger filters**: independently enable manual, automatic-threshold, and overflow-recovery compaction.
- **Custom compaction threshold**: optionally trigger compaction at the lower of a fixed token count and a percentage of the current main model's context window, without choosing a threshold model.
- **Settings-menu UI**: configured from your Pi Roam settings, not from a conversation command.
- **Localization**: English and Simplified Chinese (`zh-CN` and `zh-Hans`).
- **No credential storage**: requests use the model providers and credentials already configured in Pi Roam.

## Install

From npm:

```sh
pi-roam plugin install npm:pi-roam-compaction-model@0.1.0
```

Or from a local checkout:

```sh
pi-roam plugin install /path/to/pi-roam-compaction-model
```

Then apply the plugin changes and restart any running session workers when Pi asks.

## Configure

1. Open your personal settings in Pi Roam.
2. Select **Compaction model**.
3. Choose **Follow main model** or **Use dedicated model**.
4. In dedicated mode, select a model and thinking level.
5. Select the compaction reasons that should use the dedicated model.

Turning all three reasons off pauses routing while preserving the model selection.

To use a custom compaction threshold (in either model mode):

1. Turn on **Custom compaction threshold**.
2. Set **Context size (tokens)** and **Context percentage (%)** (1–100), then press Enter or **Save**.
3. Pi compacts once the context passes the lower of the two thresholds for the current main model's context window. Changing the main model recomputes the percentage automatically.

## Behavior

With **Custom compaction threshold** on, the plugin contributes a threshold-only `compaction.modelOverrides` entry for the main model to Pi's `HarnessSettings` (`reserveTokens = contextWindow - min(tokens, floor(contextWindow * percent / 100))`, `backgroundTokens: 0`, leaving native `keepRecentTokens` and enabled policy intact). Threshold compaction then runs through Durable's native `threshold` compaction and honors the plugin's **Applies to** routing (`threshold` reason). Models other than the main model keep Pi's native threshold policy. Turning the switch off removes the override entirely.

Pi Roam still selects the compaction range, preserves recent context, and places the resulting summary. In dedicated mode this plugin replaces only the summarization request.

A dedicated-model failure returns control to Pi Roam's native compaction task, which uses the conversation's current main model and its normal retry behavior. User cancellation is not treated as a model failure and never triggers another summarization request.

If the selected model and thinking level are identical to the conversation's, the plugin leaves the request to native compaction directly.

The dedicated model does not have to be a model in use in the session: when it is absent from the harness's `Models`, the plugin resolves it from the model providers the session's agents may Use (via `WorkerDefinitions`, `ModelProviderCode` and the provider's `authorize`).

The dedicated model's context window must be large enough for the serialized conversation. If it cannot handle the request, fallback applies.

Avoid running another plugin that returns a summary from Durable's `CompactionTask.beforeCompact` hook for the same conversations. Durable uses the first explicit hook decision.

## Compatibility

- Pi Roam `^1.10.0`
- Node.js `>=26.15.1`

The summary prompts and transcript serialization mirror Pi Durable 1.10.0's native implementation because neither is exported through Roam's worker API. Review them when upgrading Pi Roam.

## Develop

```sh
npm install --ignore-scripts
npm run check
npm test
npm run test:page
```

## License

MIT

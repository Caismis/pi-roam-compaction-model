// The settings page and stored-state labels. English is the fallback; both Simplified Chinese locale choices share a catalog.

import { compactionPlugin } from "./plugin.ts";

const SIMPLIFIED_CHINESE = {
	sectionTitle: "压缩模型",
	kindTitle: "压缩模型",
	tickRead: "读取压缩模型设置",
	tickEdit: "更改压缩模型设置",
	intro: "为上下文压缩选择专用模型，不影响对话使用的主模型。专用模型不可用或生成失败时，自动回退当前会话的主模型。",
	mode: "压缩模型",
	modeDescription: "跟随主模型完全不拦截 Pi 的原生压缩流程。",
	followMain: "跟随主模型",
	dedicated: "使用专用模型",
	modelMissing: "尚未选择专用模型。压缩将继续使用当前会话的主模型。",
	fallbackDescription: "模型不存在、认证失败、请求失败或摘要无效时，Pi 会使用当前会话的主模型重试原生压缩。",
	triggers: "生效范围",
	triggersDescription: "选择哪些压缩使用专用模型；全部关闭可暂停路由，同时保留模型选择。",
	manual: "手动压缩",
	manualDescription: "通过 /compact 或“压缩上下文”发起的压缩。",
	threshold: "阈值自动压缩",
	thresholdDescription: "上下文接近窗口上限时触发的后台或阻塞压缩。",
	overflow: "溢出恢复",
	overflowDescription: "请求超出上下文窗口后，重试前的压缩。",
	customThreshold: "自定义压缩阈值",
	customThresholdDescription:
		"上下文达到指定的 token 量或主模型上下文窗口的百分比（两者取较低值）时触发压缩。百分比按当前会话主模型自动计算，无需指定模型。",
	thresholdTokens: "上下文量（tokens）",
	thresholdTokensDescription: "触发阈值对应的固定 token 量，最小为 1。",
	thresholdPercent: "上下文百分比（%）",
	thresholdPercentDescription: "触发阈值占当前主模型上下文窗口的百分比，范围 1–100。",
	customThresholdNote:
		"两者取较低值生效；触发后的摘要模型仍由上方压缩模型与生效范围决定，关闭开关即恢复 Pi 原生阈值。",
	customThresholdReadOnly: (tokens: number, percent: number) =>
		`当前自定义阈值：${tokens} tokens 或 ${percent}%（取较低者）。`,
	positiveInteger: "请输入大于 0 的整数。",
	percentRange: "请输入 1–100 之间的整数。",
	save: "保存",
	loading: "正在读取压缩模型设置…",
	unavailable: "当前无法读取压缩模型设置。",
	saveFailed: "无法保存压缩模型设置，请重试。",
} as const;

export const messages = compactionPlugin.messages({
	en: {
		sectionTitle: "Compaction model",
		kindTitle: "Compaction model",
		tickRead: "Read compaction model settings",
		tickEdit: "Change compaction model settings",
		intro: "Use a dedicated model for context compaction without changing the model used by the conversation. If the dedicated model is unavailable or fails, Pi automatically falls back to the conversation's main model.",
		mode: "Compaction model",
		modeDescription: "Follow main model leaves Pi's native compaction flow untouched.",
		followMain: "Follow main model",
		dedicated: "Use dedicated model",
		modelMissing: "No dedicated model is selected. Compaction will use the conversation's main model.",
		fallbackDescription:
			"If the model is missing, authentication fails, the request fails, or the summary is invalid, Pi retries with native compaction on the conversation's main model.",
		triggers: "Applies to",
		triggersDescription:
			"Choose which compactions use the dedicated model. Turn all three off to pause routing without losing the selection.",
		manual: "Manual compaction",
		manualDescription: "Compaction started with /compact or Compact context.",
		threshold: "Automatic threshold compaction",
		thresholdDescription: "Background or blocking compaction as the context approaches its window limit.",
		overflow: "Overflow recovery",
		overflowDescription: "Compaction before retrying a request that exceeded the context window.",
		customThreshold: "Custom compaction threshold",
		customThresholdDescription:
			"Trigger compaction at the lower of a fixed token count and a percentage of the main model's context window. The percentage uses the current main model automatically; no model needs to be chosen.",
		thresholdTokens: "Context size (tokens)",
		thresholdTokensDescription: "Fixed token count for the trigger threshold; at least 1.",
		thresholdPercent: "Context percentage (%)",
		thresholdPercentDescription: "Percentage of the current main model's context window, from 1 to 100.",
		customThresholdNote:
			"The lower of the two triggers. The compaction model and Applies to settings above still decide which model writes the summary. Turn the switch off to restore Pi's native thresholds.",
		customThresholdReadOnly: (tokens: number, percent: number) =>
			`Current custom threshold: ${tokens} tokens or ${percent}% (whichever is lower).`,
		positiveInteger: "Enter a positive whole number.",
		percentRange: "Enter a whole number from 1 to 100.",
		save: "Save",
		loading: "Loading compaction model settings…",
		unavailable: "Compaction model settings are unavailable right now.",
		saveFailed: "Couldn't save the compaction model settings. Try again.",
	},
	"zh-CN": SIMPLIFIED_CHINESE,
	"zh-Hans": SIMPLIFIED_CHINESE,
});

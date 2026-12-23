// The personal settings-menu section. It edits the seeded server value at Pi; no conversation command or thing page is registered.

import { Button } from "@earendil-works/elanor-react";
import { defineFacet, idOf, PI_WORKSPACE, Translations } from "@earendil-works/pi-roam/v1";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { ModelProvider, type ProviderId, type ProviderRows } from "@earendil-works/pi-roam/v1/providers";
import {
	CompressIcon,
	ErrorLine,
	InputRow,
	PickRow,
	RowList,
	RowNote,
	SwitchRow,
	useAction,
	useHeldEach,
	useMessages,
	useThing,
	useThings,
} from "@earendil-works/pi-roam/v1/web";
import { type PreferenceSectionProps, preferenceSection } from "@earendil-works/pi-roam/v1/web/preferences";
import { ModelPicker } from "@earendil-works/pi-roam/v1/web/providers";
import { useMemo, useState } from "react";
import {
	type CompactionMode,
	type CompactionReason,
	type CompactionSettingsFields,
	CompactionSettingsKind,
	type CustomThresholdSettings,
	withCustomThreshold,
} from "./contract.ts";
import { messages } from "./messages.ts";
import { compactionPlugin } from "./plugin.ts";
import { ModelProviderModels } from "./provider-models.ts";

export default defineFacet((_host, self) => {
	preferenceSection(self, {
		name: "compaction-model",
		title: messages.message("sectionTitle"),
		icon: CompressIcon,
		component: CompactionModelSection,
	});
	self.contribute(Translations, messages.translations);
});

const READ = ["settings"] as const;

export function CompactionModelSection(_props: PreferenceSectionProps) {
	const { t } = useMessages(messages);
	const list = useThings(PI_WORKSPACE, { kind: CompactionSettingsKind });
	const row = list.kind === "ready" ? list.rows.findLast((each) => !each.hidden) : undefined;
	const thing = row === undefined ? undefined : idOf(CompactionSettingsKind, row);
	const hold = useThing(CompactionSettingsKind, PI_WORKSPACE, thing, READ);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const edit = held?.can.edit;
	const action = useAction(edit === undefined ? undefined : held);
	const offered = useProviderModels();
	if (list.kind === "loading" || (thing !== undefined && hold.kind === "loading"))
		return <RowNote>{t("loading")}</RowNote>;
	if (list.kind !== "ready" || held === undefined) return <RowNote>{t("unavailable")}</RowNote>;

	const settings = held.data.settings;
	const models = offered.kind === "ready" ? offered.rows : undefined;
	const update = (fields: CompactionSettingsFields) => {
		if (edit !== undefined) void action.overlap((ctx) => edit.setFields(fields, ctx));
	};
	const modeOptions = [
		{ value: "follow-main" as const, label: t("followMain") },
		{ value: "dedicated" as const, label: t("dedicated") },
	];
	const toggleReason = (reason: CompactionReason, enabled: boolean) => {
		const reasons = enabled
			? [...new Set([...settings.reasons, reason])]
			: settings.reasons.filter((each) => each !== reason);
		update({ reasons });
	};

	return (
		<div data-compaction-model-settings={compactionPlugin.name} data-compaction-models-status={offered.kind}>
			<RowNote>{t("intro")}</RowNote>
			<RowList>
				<PickRow<CompactionMode>
					data={{ "data-compaction-mode": "" }}
					description={t("modeDescription")}
					label={t("mode")}
					onPick={edit === undefined ? undefined : (mode) => update({ mode })}
					options={modeOptions}
					pending={action.pending}
					presentation="dropdown"
					value={settings.mode}
				/>
			</RowList>
			{settings.mode === "dedicated" ? (
				<>
					<RowList>
						<ModelPicker
							addProvidersAt={PI_WORKSPACE}
							models={models}
							onChange={edit === undefined ? undefined : (model: ModelChoice) => update({ model })}
							value={settings.model}
							variant="rows"
						/>
					</RowList>
					{settings.model === null ? <RowNote>{t("modelMissing")}</RowNote> : null}
					<RowNote>{t("fallbackDescription")}</RowNote>
					<RowNote>{t("triggersDescription")}</RowNote>
					<RowList>
						<ReasonRow
							checked={settings.reasons.includes("manual")}
							description={t("manualDescription")}
							disabled={edit === undefined || action.pending}
							label={t("manual")}
							onChange={(enabled) => toggleReason("manual", enabled)}
							reason="manual"
						/>
						<ReasonRow
							checked={settings.reasons.includes("threshold")}
							description={t("thresholdDescription")}
							disabled={edit === undefined || action.pending}
							label={t("threshold")}
							onChange={(enabled) => toggleReason("threshold", enabled)}
							reason="threshold"
						/>
						<ReasonRow
							checked={settings.reasons.includes("overflow")}
							description={t("overflowDescription")}
							disabled={edit === undefined || action.pending}
							label={t("overflow")}
							onChange={(enabled) => toggleReason("overflow", enabled)}
							reason="overflow"
						/>
					</RowList>
				</>
			) : null}
			{settings.mode === "dedicated" && offered.kind === "failed" ? <RowNote>{offered.error}</RowNote> : null}
			{settings.mode === "dedicated" && offered.kind === "unavailable" ? <RowNote>{offered.why}</RowNote> : null}
			<CustomThresholdBlock
				value={withCustomThreshold(settings).customThreshold}
				disabled={edit === undefined}
				onSave={(customThreshold) => update({ customThreshold })}
			/>
			<ErrorLine text={action.error} />
		</div>
	);
}

function CustomThresholdBlock({
	value,
	disabled,
	onSave,
}: {
	readonly value: CustomThresholdSettings;
	readonly disabled: boolean;
	onSave: (next: CustomThresholdSettings) => void;
}) {
	const { t } = useMessages(messages);
	return (
		<>
			<RowList>
				<SwitchRow
					checked={value.enabled}
					data={{ "data-compaction-custom-threshold": "" }}
					description={t("customThresholdDescription")}
					disabled={disabled}
					label={t("customThreshold")}
					onChange={(enabled) => onSave({ ...value, enabled })}
				/>
				{value.enabled && !disabled ? (
					<>
						<ThresholdNumberRow
							field="tokens"
							label={t("thresholdTokens")}
							description={t("thresholdTokensDescription")}
							value={value.tokens}
							onSave={(tokens) => onSave({ ...value, tokens })}
						/>
						<ThresholdNumberRow
							field="percent"
							label={t("thresholdPercent")}
							description={t("thresholdPercentDescription")}
							value={value.percent}
							onSave={(percent) => onSave({ ...value, percent })}
						/>
					</>
				) : null}
			</RowList>
			{value.enabled ? (
				<RowNote>
					{disabled ? t("customThresholdReadOnly", value.tokens, value.percent) : t("customThresholdNote")}
				</RowNote>
			) : null}
		</>
	);
}

/** Numeric threshold field: edits a draft, commits on Enter or Save, keeps the draft if invalid or unsaved. */
function ThresholdNumberRow({
	field,
	label,
	description,
	value,
	onSave,
}: {
	readonly field: "tokens" | "percent";
	readonly label: string;
	readonly description: string;
	readonly value: number;
	onSave: (next: number) => void;
}) {
	const { t } = useMessages(messages);
	const [draft, setDraft] = useState<string | undefined>(undefined);
	const shown = draft ?? String(value);
	const dirty = draft !== undefined && draft.trim() !== String(value);
	const problem = !dirty ? undefined : problemOf(field, draft ?? "", t);
	const commit = () => {
		if (!dirty || problem !== undefined || draft === undefined) return;
		onSave(Number(draft.trim()));
	};
	return (
		<>
			<InputRow
				data={{ [`data-compaction-threshold-${field}`]: "" }}
				description={description}
				label={label}
				value={shown}
				onChange={setDraft}
				onSubmit={commit}
				end={
					dirty ? (
						<Button data-compaction-threshold-save={field} disabled={problem !== undefined} onClick={commit}>
							{t("save")}
						</Button>
					) : undefined
				}
			/>
			{problem === undefined ? null : <li>{problem}</li>}
		</>
	);
}

function problemOf(
	field: "tokens" | "percent",
	raw: string,
	t: (key: "positiveInteger" | "percentRange") => string,
): string | undefined {
	const text = raw.trim();
	if (!/^\d+$/.test(text)) return field === "percent" ? t("percentRange") : t("positiveInteger");
	const value = Number(text);
	if (!Number.isSafeInteger(value) || value < 1) return field === "percent" ? t("percentRange") : t("positiveInteger");
	if (field === "percent" && value > 100) return t("percentRange");
	return undefined;
}

type ProviderModels =
	| { readonly kind: "loading" }
	| { readonly kind: "unavailable"; readonly why: string }
	| { readonly kind: "failed"; readonly error: string }
	| { readonly kind: "ready"; readonly rows: readonly ProviderRows[] };

const PROVIDER_READ = ["providerName", "models"] as const;

/** The providers configured at Pi, not the narrower set admitted to one session's agents. */
function useProviderModels(): ProviderModels {
	const { t } = useMessages(messages);
	const listed = useThings(PI_WORKSPACE, { from: "here" });
	const providers = useMemo(
		() =>
			listed.kind === "ready"
				? listed.rows.filter((row) => row.letIn && !row.hidden && row.implements === ModelProvider.name)
				: [],
		[listed],
	);
	const params = useMemo(() => providers.map((provider) => ({ provider: provider.thing as ProviderId })), [providers]);
	const holds = useHeldEach(ModelProviderModels, params, PROVIDER_READ);
	return useMemo((): ProviderModels => {
		if (listed.kind === "loading" || holds.some((hold) => hold.kind === "loading")) return { kind: "loading" };
		if (listed.kind === "failed") return { kind: "failed", error: listed.error };
		if (listed.kind === "unavailable") return { kind: "unavailable", why: t("unavailable") };
		const rows: ProviderRows[] = [];
		for (const [index, provider] of providers.entries()) {
			const hold = holds[index];
			if (hold?.kind !== "ready") continue;
			rows.push({
				provider: provider.thing as ProviderRows["provider"],
				name: provider.name,
				providerName: hold.held.data.providerName,
				models: hold.held.data.models.rows,
			});
		}
		return { kind: "ready", rows };
	}, [listed, providers, holds, t]);
}

function ReasonRow({
	reason,
	label,
	description,
	checked,
	disabled,
	onChange,
}: {
	readonly reason: CompactionReason;
	readonly label: string;
	readonly description: string;
	readonly checked: boolean;
	readonly disabled: boolean;
	readonly onChange: (enabled: boolean) => void;
}) {
	return (
		<SwitchRow
			checked={checked}
			data={{ [`data-compaction-reason-${reason}`]: "" }}
			description={description}
			disabled={disabled}
			label={label}
			onChange={onChange}
		/>
	);
}

// The section heading used by settings navigation; exported for page tests.
export const SECTION_TITLE = messages.message("sectionTitle");
export const TRIGGERS_HEADING = messages.message("triggers");

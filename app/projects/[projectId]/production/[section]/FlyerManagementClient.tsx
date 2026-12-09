"use client";

import Link from "next/link";
import type { ProjectPerformanceRecord } from "@/lib/firestore";
import { FLYER_DISTRIBUTION_CHANNEL_LABELS, getPrintMilestoneCompletion } from "@/lib/flyers";
import { formatPerformanceDate } from "@/lib/performance";
import { getProjectRevision } from "@/lib/project-revisions";
import {
  normalizeFlyer,
  type FlyerManagement,
  type PrintItemManagement,
} from "@/lib/production-management";
import {
  CheckboxField,
  CheckList,
  DetailList,
  EditorDrawer,
  Field,
  ManagementSection,
  ProductionHeader,
  ReferencePanel,
  SectionNav,
  TextareaField,
  displayValue,
  numberOrUndefined,
  styles,
  useProductionEditor,
} from "./ProductionCommon";
import { FlyerDistributionFields, FlyersPanel } from "./FlyersPanel";

type Block = keyof FlyerManagement & string;
const labels: Record<Block, string> = {
  specifications: "共通制作情報",
  flyer: "チラシ",
  poster: "ポスター",
  information: "掲載情報確認",
  distribution: "公演共通の配布計画",
};
const links = [
  { id: "specifications", label: labels.specifications },
  { id: "flyer", label: labels.flyer },
  { id: "poster", label: labels.poster },
  { id: "information", label: labels.information },
  { id: "distribution", label: labels.distribution },
];

export function FlyerManagementClient({ project, management }: { project: ProjectPerformanceRecord; management?: FlyerManagement }) {
  const editor = useProductionEditor(project.id, "flyer", normalizeFlyer(management), getProjectRevision(project.revisions, "flyer"));
  const basic = project.data.performanceInfo;
  const shows = project.data.performances ?? [];
  const title = basic?.title || project.legacyTitle || "公演タイトル未設定";
  const commonDistribution = editor.data.distribution;
  const hasLegacyDates = Boolean(commonDistribution?.distributionStartDate || commonDistribution?.started === true);

  const patch = <K extends Block>(block: K, value: Partial<NonNullable<FlyerManagement[K]>>) =>
    editor.setDraft((current) => ({ ...current, [block]: { ...(current[block] as object), ...value } }));

  return (
    <main className={styles.page}>
      <ProductionHeader projectId={project.id} title={title} sectionTitle="チラシ・ポスター" eyebrow="PRODUCTION / FLYER & POSTER" />
      <ReferencePanel items={[
        { label: "公演", value: `${displayValue(basic?.performanceName)} / ${title}` },
        { label: "公演日時", value: shows.map((show) => formatPerformanceDate(show.date)).join("、") || "未設定" },
        { label: "会場", value: displayValue(project.data.venue?.name) },
        { label: "上演時間", value: basic?.durationMinutes ? `${basic.durationMinutes}分` : "未設定" },
      ]} />
      {editor.message && <p className={styles.successMessage}>{editor.message}</p>}
      <SectionNav links={links} />
      <div className={styles.content}>
        <ManagementSection id="specifications" title={labels.specifications} block="specifications" onEdit={editor.open}>
          <DetailList items={[
            { label: "デザイン担当", value: displayValue(editor.data.specifications?.designer) },
            { label: "表面デザイン", value: displayValue(editor.data.specifications?.surfaceDesign) },
            { label: "ポスター", value: editor.data.specifications?.posterUsesFlyerFront === false ? "独自デザイン" : "チラシ表面デザインを使用" },
          ]} />
        </ManagementSection>
        <FlyersPanel projectId={project.id} legacyFlyer={editor.data.flyer} onEditLegacy={() => editor.open("flyer")} />
        {renderPrintSection("poster", "ポスター")}
        <ManagementSection id="information" title={labels.information} block="information" onEdit={editor.open}>
          <CheckList items={[
            { label: "公演情報確定", complete: editor.data.information?.informationFinalized },
            { label: "協賛・後援等掲載情報確認", complete: editor.data.information?.sponsorInfoReady },
            { label: "ロゴ素材確認", complete: editor.data.information?.logoMaterialsReady },
            { label: "校正", complete: editor.data.information?.proofread },
          ]} />
          <Link className={styles.materialLink} href={`/projects/${project.id}/assets`}>登録済みの共有資料を見る →</Link>
        </ManagementSection>
        <ManagementSection id="distribution" title={labels.distribution} block="distribution" onEdit={editor.open}>
          {hasLegacyDates && <div className={styles.subForm}>
            <p className={styles.description}>旧形式の配布開始情報（チラシ未指定）</p>
            <DetailList items={[
              { label: "旧配布開始予定日", value: displayValue(commonDistribution?.distributionStartDate) },
              { label: "旧配布開始確認", value: commonDistribution?.started === true ? "開始済み" : "未開始" },
            ]} />
            <p className={styles.description}>必要な情報を対象チラシの配布管理に登録した後、この共通情報の編集から旧予定日と開始確認を整理できます。</p>
          </div>}
          <p className={styles.description}>配布先（計画）</p>
          <CheckList items={[
            { label: "会場", complete: editor.data.distribution?.venue },
            { label: "施設", complete: editor.data.distribution?.facilities },
            { label: "折込", complete: editor.data.distribution?.inserts },
            { label: "DM", complete: editor.data.distribution?.dm },
            { label: "出演者配布", complete: editor.data.distribution?.performers },
          ]} />
          {(editor.data.distribution?.other || editor.data.distribution?.note) && <p className={styles.note}>{[editor.data.distribution.other, editor.data.distribution.note].filter(Boolean).join("\n")}</p>}
        </ManagementSection>
      </div>
      {editor.active && <EditorDrawer title={labels[editor.active]} saving={editor.saving} error={editor.error} conflict={editor.conflict} onReload={editor.reloadLatest} onClose={editor.close} onSave={() => editor.save(labels[editor.active!])}>{renderEditor()}</EditorDrawer>}
    </main>
  );

  function renderPrintSection(block: "flyer" | "poster", label: string) {
    const value = editor.data[block] ?? {};
    return <ManagementSection id={block} title={label} block={block} onEdit={editor.open}>
      <CheckList items={[{ label: `${label}を使用`, complete: value.enabled }]} />
      <DetailList items={[
        { label: "仕様・部数", value: [value.size, value.sides === "single" ? "片面" : value.sides === "double" ? "両面" : "", value.quantity !== undefined ? `${value.quantity}部` : ""].filter(Boolean).join(" / ") || "未設定" },
        { label: "印刷業者", value: displayValue(value.printer) },
        { label: "入稿", value: `${displayValue(value.submissionPlannedDate)}（予定） / ${displayValue(value.submissionDate)}（実績）` },
        { label: "納品", value: `${displayValue(value.deliveryPlannedDate)}（予定） / ${displayValue(value.deliveryDate)}（実績）` },
        { label: "印刷費", value: value.printCost === undefined ? "未設定" : `${value.printCost.toLocaleString()}円` },
      ]} />
      {value.enabled && getPrintMilestoneCompletion(value, "submission") === "inferred-from-delivery" &&
        <p className={styles.note}>納品実績があるため、入稿タスクは完了扱いです。</p>}
    </ManagementSection>;
  }

  function renderEditor() {
    switch (editor.active) {
      case "specifications": {
        const value = editor.draft.specifications ?? {};
        return <div className={styles.formGrid}><Field label="デザイン担当" value={value.designer ?? ""} onChange={(next) => patch("specifications", { designer: next })} /><TextareaField label="表面デザイン" value={value.surfaceDesign ?? ""} onChange={(next) => patch("specifications", { surfaceDesign: next })} /><CheckboxField label="ポスターにチラシ表面デザインを使用" checked={value.posterUsesFlyerFront ?? true} onChange={(checked) => patch("specifications", { posterUsesFlyerFront: checked })} full /></div>;
      }
      case "flyer":
      case "poster":
        return renderPrintEditor(editor.active, editor.draft[editor.active] ?? {});
      case "information": {
        const value = editor.draft.information ?? {};
        return <div className={styles.formGrid}><CheckboxField label="公演情報確定" checked={value.informationFinalized ?? false} onChange={(checked) => patch("information", { informationFinalized: checked })} /><CheckboxField label="協賛・後援等掲載情報確認" checked={value.sponsorInfoReady ?? false} onChange={(checked) => patch("information", { sponsorInfoReady: checked })} /><CheckboxField label="ロゴ素材確認" checked={value.logoMaterialsReady ?? false} onChange={(checked) => patch("information", { logoMaterialsReady: checked })} /><CheckboxField label="校正" checked={value.proofread ?? false} onChange={(checked) => patch("information", { proofread: checked })} /></div>;
      }
      case "distribution": {
        const value = editor.draft.distribution ?? {};
        return <div className={styles.formGrid}>
          {hasLegacyDates && (value.distributionStartDate || value.started === true
            ? <details className={`${styles.fullField} ${styles.subForm}`}>
              <summary>旧配布開始情報を整理</summary>
              <DetailList items={[
                { label: "解除する予定日", value: displayValue(value.distributionStartDate) },
                { label: "解除する開始確認", value: value.started === true ? "開始済み" : "未開始" },
              ]} />
              <p className={styles.description}>確認して保存すると、旧予定日と開始確認だけを解除します。公演共通の配布先・その他・備考、個別チラシ、過去の履歴は保持します。</p>
              <div className={styles.variantActions}>
                <button type="button" onClick={() => patch("distribution", { distributionStartDate: undefined, started: undefined })}>旧予定日と開始確認を解除</button>
              </div>
            </details>
            : <p className={styles.fullField} role="status">保存すると旧予定日と開始確認を解除します。</p>)}
          <fieldset className={`${styles.formGrid} ${styles.fullField} ${styles.subForm}`}>
            <legend>配布先（計画）</legend>
            {(["venue", "facilities", "inserts", "dm", "performers"] as const).map((key) => <CheckboxField key={key}
              label={FLYER_DISTRIBUTION_CHANNEL_LABELS[key]}
              checked={value[key] ?? false} onChange={(checked) => patch("distribution", { [key]: checked })} />)}
          </fieldset>
          <TextareaField label="その他" value={value.other ?? ""} onChange={(next) => patch("distribution", { other: next })} />
          <TextareaField label="備考" value={value.note ?? ""} onChange={(next) => patch("distribution", { note: next })} />
        </div>;
      }
      default:
        return null;
    }
  }

  function renderPrintEditor(block: "flyer" | "poster", value: PrintItemManagement) {
    const label = block === "flyer" ? "チラシ" : "ポスター";
    return <div className={styles.formGrid}>
      {block === "flyer" && <Field label="チラシ名" value={value.name ?? ""} onChange={(next) => patch(block, { name: next })} />}
      <CheckboxField label={`${label}を使用する`} checked={value.enabled ?? false} onChange={(checked) => patch(block, { enabled: checked })} />
      <Field label="サイズ" value={value.size ?? ""} onChange={(next) => patch(block, { size: next })} />
      <label className={styles.field}><span>片面・両面</span><select value={value.sides ?? ""} onChange={(event) => patch(block, { sides: event.target.value as PrintItemManagement["sides"] })}><option value="">未設定</option><option value="single">片面</option><option value="double">両面</option></select></label>
      <Field label="部数" type="number" min={0} value={value.quantity ?? ""} onChange={(next) => patch(block, { quantity: numberOrUndefined(next) })} />
      <Field label="印刷業者" value={value.printer ?? ""} onChange={(next) => patch(block, { printer: next })} />
      <Field label="入稿予定日" type="date" value={value.submissionPlannedDate ?? ""} onChange={(next) => patch(block, { submissionPlannedDate: next })} />
      <Field label="入稿日" type="date" value={value.submissionDate ?? ""} onChange={(next) => patch(block, { submissionDate: next })} />
      <Field label="納品予定日" type="date" value={value.deliveryPlannedDate ?? ""} onChange={(next) => patch(block, { deliveryPlannedDate: next })} />
      <Field label="納品日" type="date" value={value.deliveryDate ?? ""} onChange={(next) => patch(block, { deliveryDate: next })} />
      <Field label="印刷費" type="number" min={0} value={value.printCost ?? ""} onChange={(next) => patch(block, { printCost: numberOrUndefined(next) })} />
      {block === "flyer" && <FlyerDistributionFields value={value} onChange={(distribution) => patch("flyer", distribution)} />}
    </div>;
  }
}

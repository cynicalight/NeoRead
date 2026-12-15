import { t } from "../i18n";
import type {
  AIConfig,
  Document,
  ResearchProject,
  WorkbenchAutomationInput,
} from "@neoread/core";
import { automationDefaults, ruleFor } from "./workbench-automation-config";

export function createResearchWatch(
  p: ResearchProject,
  documents: Document[],
  keywords: string,
  config: AIConfig | undefined,
): WorkbenchAutomationInput {
  const terms = keywords.trim();
  const scope = documents.filter(
    (d) => !d.deletedAt && p.documentIds.includes(d.id),
  );
  if (!terms || !scope.length || scope.length !== p.documentIds.length)
    throw Error(t("请检查公开检索词和项目资料范围"));
  const defaults = automationDefaults(config);
  return {
    ...defaults,
    name: `${t("文献追踪")} · ${terms}`.slice(0, 80),
    rule: ruleFor("weekly", defaults.rule.timeZone),
    libraries: [...new Set(scope.map((d) => d.library))],
    documentIds: [...p.documentIds],
    prompt: [
      t(
        "请联网查找过去七天公开的新论文，优先核对 arXiv、OpenAlex 或出版方页面。",
      ),
      `${t("公开检索词")} · ${JSON.stringify(terms)}`,
      t(
        "只用上述公开检索词查询，不上传本地资料。搜索不可用或没有可核查结果时，直接说明。",
      ),
      t(
        "用 DOI、arXiv 编号和标题去掉重复论文及本会话已报告的条目。列出最多五篇，附标题、日期、原文链接、相关理由和待核实的问题。不要自行导入论文或修改书库。",
      ),
    ].join("\n"),
  };
}

import type { FootnoteTemplate } from "@neoread/api";
import { t } from "../i18n";
import type { LoadedStyle } from "./styles";

export const CUSTOM_STYLE = "journal-footnote";
export const defaultTemplate: FootnoteTemplate = {
  name: "",
  pattern:
    "{作者}：《{标题}》，《{期刊}》{年}年第{期}期，第 {引文所在页码} 页。",
};

// Field names are part of the saved document, independent of the UI language.
const fields = new Map([
  ["作者", '<names variable="author"><name delimiter="、"/></names>'],
  ["标题", '<text variable="title"/>'],
  ["期刊", '<text variable="container-title"/>'],
  ["年", '<date variable="issued"><date-part name="year"/></date>'],
  ["卷", '<text variable="volume"/>'],
  ["期", '<text variable="issue"/>'],
  ["文献起止页", '<text variable="page"/>'],
  ["引文所在页码", '<text variable="locator"/>'],
  ["DOI", '<text variable="DOI"/>'],
]);
export const templateFields = Array.from(fields.keys());

function literal(value: string) {
  const escaped = value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
  return value ? `<text value="${escaped}"/>` : "";
}

export function footnoteStyle(template?: FootnoteTemplate): LoadedStyle {
  if (
    !template?.name.trim() ||
    template.name.length > 80 ||
    template.pattern.length > 1000
  )
    throw new Error(t("请填写模板名称和脚注格式。"));
  const parts = template.pattern.split(
    /((?:第\s*)?\{引文所在页码\}(?:\s*页)?|\{[^{}]+\})/,
  );
  const invalid = () => new Error(t("请用「插入字段」添加有效的脚注字段。"));
  if (parts.length === 1) throw invalid();
  const body = parts
    .map((part, i) => {
      if (i % 2 === 0) {
        if (/[{}]/.test(part)) throw invalid();
        return literal(part);
      }
      const start = part.indexOf("{");
      const end = part.indexOf("}");
      const key = part.slice(start + 1, end);
      const field = fields.get(key);
      if (!field) throw invalid();
      if (key !== "引文所在页码") return field;
      return `<choose><if variable="locator" locator="page" match="all">${literal(part.slice(0, start))}${field}${literal(part.slice(end + 1))}</if></choose>`;
    })
    .join("");
  return {
    id: CUSTOM_STYLE,
    noteStyle: true,
    hasBibliography: false,
    defaultLocale: "zh-CN",
    xml: `<style xmlns="http://purl.org/net/xbiblio/csl" version="1.0" class="note" default-locale="zh-CN"><info><title>Journal footnote</title><id>urn:neoread:journal-footnote</id></info><locale><terms><term name="page-range-delimiter">–</term></terms></locale><citation><layout delimiter="；">${body}</layout></citation></style>`,
  };
}

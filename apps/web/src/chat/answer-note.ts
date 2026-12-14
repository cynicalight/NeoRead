import {
  neoreadLink,
  type LibraryResourceRef,
  type Message,
} from "@neoread/core";
import { fromMarkdown } from "mdast-util-from-markdown";
import { unified } from "unified";
import { visit } from "unist-util-visit";
import { t } from "../i18n";
import { remarkChatCitations } from "./citations";
import { chatMarkdownPlugins } from "./markdown-plugins";

const syntax = unified().use(chatMarkdownPlugins).freeze().data();

// Keep the original Markdown (including code, equations and web links) intact.
// Use the chat renderer’s citation rules to append only sources the answer cites.
export function answerNote(
  message: Pick<Message, "documentId" | "content" | "references">,
  resources: LibraryResourceRef[],
) {
  const links = new Map<string, string>();
  for (const ref of message.references ?? []) {
    const key = ref.sourceId || ref.blockId;
    if (!key || !message.documentId) continue;
    const page = ref.location?.type === "pdf" ? ref.location.page : undefined;
    const href = neoreadLink({ id: message.documentId, page });
    links.set(
      key,
      `[${key} · ${page ? t("第 {{page}} 页", { page }) : t("原文")}](${href})`,
    );
  }
  for (const ref of resources) {
    const href = neoreadLink({
      id: ref.documentId,
      page: ref.page,
      annotation: ref.annotationId,
    });
    const title = ref.title.replace(/[\[\]\\\r\n]/g, " ").trim() || t("原文");
    links.set(
      ref.id,
      `[${ref.id} · ${title}${ref.page ? ` · ${t("第 {{page}} 页", { page: ref.page })}` : ""}](${href})`,
    );
  }
  // Only strip blank lines. Leading spaces and tabs can start a code block.
  const body = message.content
    .replace(/^(?:[ \t]*\r?\n)+/, "")
    .replace(/\r?\n[ \t\r\n]*$/, "");
  if (!links.size) return body;
  const tree = fromMarkdown(body, {
    extensions: syntax.micromarkExtensions,
    mdastExtensions: syntax.fromMarkdownExtensions,
  });
  remarkChatCitations({ sourceIds: [...links.keys()] })(tree);
  const cited = new Set<string>();
  visit(tree, "link", (node) => {
    if (node.position || !node.url.startsWith("#neoread-evidence?")) return;
    for (const key of new URLSearchParams(node.url.split("?")[1]).getAll(
      "source",
    )) {
      const link = links.get(key);
      if (link) cited.add(link);
    }
  });
  return cited.size
    ? `${body}\n\n**${t("引用来源")}**\n\n- ${[...cited].join("\n- ")}`
    : body;
}

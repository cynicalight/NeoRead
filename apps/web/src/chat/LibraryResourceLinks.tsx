import { useMemo, useState, type ReactNode } from "react";
import { ArrowUpRight, ChevronDown } from "lucide-react";
import { toast } from "sonner";
import { api, RequestError } from "@neoread/api";
import type {
  DocumentLocation,
  LibraryResourceRef,
  ToolActivity,
} from "@neoread/core";
import { Button } from "@neoread/ui/components/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@neoread/ui/components/collapsible";
import { openLinkTarget } from "../store";
import { LibraryCitationNavigation } from "./citations";
import { t } from "../i18n";

let resourceNavigation = 0;

async function navigateResource(resource: LibraryResourceRef) {
  const navigation = ++resourceNavigation;
  let location: DocumentLocation | undefined;
  let stale = false;
  try {
    if (resource.kind === "passage") {
      try {
        location = await api.resolveLibraryPassage(resource);
      } catch (error) {
        if (!(error instanceof RequestError && error.status === 409))
          throw error;
        stale = true;
      }
    }
    if (navigation !== resourceNavigation) return;
    const opened = await openLinkTarget({
      id: resource.documentId,
      annotation:
        resource.kind === "annotation" ? resource.annotationId : undefined,
      location,
    });
    if (navigation !== resourceNavigation) return;
    if (!opened) throw new Error(t("书库文档已不存在或打开已取消"));
    if (stale) toast.info(t("原文位置已失效，已打开文档"));
  } catch (error) {
    if (navigation === resourceNavigation)
      toast.error((error as Error).message);
  }
}

/**
 * Library resource IDs are unique within a session and Pi keeps earlier tool
 * results in context, so an answer may cite resources from earlier turns.
 */
export function withEarlierResources(
  earlier: ToolActivity[],
  tools?: ToolActivity[],
) {
  const own = tools?.filter((tool) => tool.resources?.length) ?? [];
  return own.length ? [...earlier, ...own] : earlier;
}

export function LibraryResourceScope({
  tools,
  resources: verifiedResources,
  children,
}: {
  tools?: ToolActivity[];
  resources?: LibraryResourceRef[];
  children: ReactNode;
}) {
  const value = useMemo(() => {
    const resources = new Map<string, LibraryResourceRef>();
    for (const tool of tools ?? []) {
      for (const resource of tool.resources ?? [])
        resources.set(resource.id, resource);
    }
    for (const resource of verifiedResources ?? [])
      resources.set(resource.id, resource);
    if (!resources.size) return undefined;
    return {
      sourceIds: [...resources.keys()],
      previews: Object.fromEntries(
        Array.from(resources, ([id, resource]) => [
          id,
          { text: resource.title, label: resource.label || resource.title },
        ]),
      ),
      navigate(id: string) {
        const resource = resources.get(id);
        if (resource) void navigateResource(resource);
      },
    };
  }, [tools, verifiedResources]);
  return (
    <LibraryCitationNavigation.Provider value={value}>
      {children}
    </LibraryCitationNavigation.Provider>
  );
}

export function LibraryResourceLinks({
  resources,
  limit,
}: {
  resources: LibraryResourceRef[];
  limit?: number;
}) {
  return (
    <ul className="min-w-0">
      {(limit === undefined ? resources : resources.slice(0, limit)).map(
        (resource) => (
          <li key={resource.id}>
            <LibraryResourceLink resource={resource} />
          </li>
        ),
      )}
    </ul>
  );
}

function LibraryResourceLink({
  resource,
  inDocumentGroup = false,
}: {
  resource: LibraryResourceRef;
  inDocumentGroup?: boolean;
}) {
  const title = resource.label
    ? `${resource.title} · ${resource.label}`
    : resource.title;
  const label =
    resource.label ||
    (resource.kind === "document"
      ? t("打开全文")
      : resource.kind === "annotation"
        ? t("打开批注")
        : t("打开原文段落"));
  return (
    <Button
      type="button"
      variant="ghost"
      size="xs"
      onClick={() => void navigateResource(resource)}
      className="h-auto max-w-full justify-start gap-1.5 px-1.5 py-0.5 text-left font-normal"
      title={title}
    >
      <ArrowUpRight
        aria-hidden="true"
        className="shrink-0 text-blue-600 dark:text-blue-400"
      />
      <span className="min-w-0 truncate">
        {inDocumentGroup ? label : title}
      </span>
    </Button>
  );
}

const referencePreviewCount = 3;

export function GroupedLibraryResourceLinks({
  resources,
}: {
  resources: LibraryResourceRef[];
}) {
  const groups = useMemo(() => {
    const documents = new Map<
      string,
      { id: string; title: string; references: LibraryResourceRef[] }
    >();
    for (const resource of resources) {
      const group = documents.get(resource.documentId);
      if (group) group.references.push(resource);
      else
        documents.set(resource.documentId, {
          id: resource.documentId,
          title: resource.title,
          references: [resource],
        });
    }
    return [...documents.values()];
  }, [resources]);

  return (
    <ReferencePreviewList
      items={groups}
      unit="documents"
      renderItem={({ id, title, references }) => (
        <li className="min-w-0 pb-2 last:pb-0" key={id}>
          <h4
            className="truncate px-1.5 pb-0.5 text-xs font-medium"
            title={title}
          >
            {title}
          </h4>
          <ReferencePreviewList
            items={references}
            unit="references"
            renderItem={(resource) => (
              <li key={resource.id}>
                <LibraryResourceLink resource={resource} inDocumentGroup />
              </li>
            )}
          />
        </li>
      )}
    />
  );
}

function ReferencePreviewList<T>({
  items,
  unit,
  renderItem,
}: {
  items: T[];
  unit: "documents" | "references";
  renderItem: (item: T) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  if (items.length <= referencePreviewCount)
    return <ul className="min-w-0">{items.map(renderItem)}</ul>;

  const remaining = items.length - referencePreviewCount;
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <ul className="min-w-0">
        {items.slice(0, referencePreviewCount).map(renderItem)}
      </ul>
      <CollapsibleTrigger
        render={
          <Button
            type="button"
            size="xs"
            variant="ghost"
            className="gap-1 px-1.5 font-normal text-muted-foreground"
          />
        }
      >
        <ChevronDown aria-hidden="true" className={open ? "rotate-180" : ""} />
        {open
          ? unit === "references"
            ? t("收起其余参考")
            : t("收起其余资料")
          : unit === "references"
            ? t("展开其余 {{count}} 条参考", { count: remaining })
            : t("展开其余 {{count}} 份资料", { count: remaining })}
      </CollapsibleTrigger>
      <CollapsibleContent>
        {open && (
          <ul className="min-w-0 pt-1">
            {items.slice(referencePreviewCount).map(renderItem)}
          </ul>
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}

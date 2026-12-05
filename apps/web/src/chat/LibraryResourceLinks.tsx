import { useMemo, type ReactNode } from "react";
import { ArrowUpRight } from "lucide-react";
import { toast } from "sonner";
import { api, RequestError } from "@neoread/api";
import type {
  DocumentLocation,
  LibraryResourceRef,
  ToolActivity,
} from "@neoread/core";
import { Button } from "@neoread/ui/components/button";
import { openLinkTarget } from "../store";
import { LibraryCitationNavigation } from "./citations";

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
    if (!opened) throw new Error("书库文档已不存在或打开已取消");
    if (stale) toast.info("原文位置已失效，已打开文档");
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
  children,
}: {
  tools?: ToolActivity[];
  children: ReactNode;
}) {
  const value = useMemo(() => {
    const resources = new Map<string, LibraryResourceRef>();
    for (const tool of tools ?? []) {
      for (const resource of tool.resources ?? [])
        resources.set(resource.id, resource);
    }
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
  }, [tools]);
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
      {resources.slice(0, limit).map((resource) => (
        <li key={resource.id}>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={() => void navigateResource(resource)}
            className="h-auto max-w-full justify-start gap-1.5 px-1.5 py-0.5 text-left font-normal"
            title={
              resource.label
                ? `${resource.title} · ${resource.label}`
                : resource.title
            }
          >
            <ArrowUpRight aria-hidden="true" />
            <span className="shrink-0 text-muted-foreground">
              {resource.id}
            </span>
            <span className="min-w-0 truncate">
              {resource.title}
              {resource.label ? ` · ${resource.label}` : ""}
            </span>
          </Button>
        </li>
      ))}
      {limit !== undefined && resources.length > limit && (
        <li className="px-1.5 text-muted-foreground">
          另有 {resources.length - limit} 项，展开查看
        </li>
      )}
    </ul>
  );
}

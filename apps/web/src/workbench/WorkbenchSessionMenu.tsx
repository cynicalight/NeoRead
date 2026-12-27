import {
  Archive,
  ArchiveRestore,
  Copy,
  Folder,
  FolderInput,
  GitFork,
  Pencil,
  Pin,
  PinOff,
  Trash2,
} from "lucide-react";
import type { DocumentChatSession } from "@neoread/core";
import {
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from "@neoread/ui/components/context-menu";
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@neoread/ui/components/dropdown-menu";
import { copyText } from "../chat/clipboard";
import { t } from "../i18n";

const kits = {
  context: {
    Item: ContextMenuItem,
    Separator: ContextMenuSeparator,
    Sub: ContextMenuSub,
    SubContent: ContextMenuSubContent,
    SubTrigger: ContextMenuSubTrigger,
  },
  dropdown: {
    Item: DropdownMenuItem,
    Separator: DropdownMenuSeparator,
    Sub: DropdownMenuSub,
    SubContent: DropdownMenuSubContent,
    SubTrigger: DropdownMenuSubTrigger,
  },
};

export type WorkbenchSessionActions = {
  onRename: (session: DocumentChatSession) => void;
  onFork: (session: DocumentChatSession) => void;
  onDelete: (session: DocumentChatSession) => void;
  onPin: (session: DocumentChatSession) => void;
  onArchive: (session: DocumentChatSession) => void;
  onMove: (session: DocumentChatSession, workspaceId: string) => void;
};

export type WorkbenchSessionWorkspaceChoice = {
  id: string;
  name: string;
  directory: string;
};

export function WorkbenchSessionMenuItems({
  kind,
  session,
  actions,
  moveChoices,
  busy,
  forking,
}: {
  kind: keyof typeof kits;
  session: DocumentChatSession;
  actions: WorkbenchSessionActions;
  moveChoices: WorkbenchSessionWorkspaceChoice[];
  busy: boolean;
  forking: boolean;
}) {
  const K = kits[kind];
  const PinIcon = session.pinned ? PinOff : Pin;
  return (
    <>
      <K.Item onClick={() => actions.onPin(session)}>
        <PinIcon />
        {session.pinned ? t("取消置顶") : t("置顶")}
      </K.Item>
      <K.Item onClick={() => actions.onRename(session)}>
        <Pencil />
        {t("重命名")}
      </K.Item>
      <K.Item disabled={forking} onClick={() => actions.onFork(session)}>
        <GitFork />
        {t("分叉会话")}
      </K.Item>
      <K.Separator />
      <K.Item onClick={() => void copyText(session.id, t("已复制 Session ID"))}>
        <Copy />
        {t("复制 Session ID")}
      </K.Item>
      {moveChoices.length > 0 && !session.automation && (
        <K.Sub>
          <K.SubTrigger disabled={busy}>
            <FolderInput />
            {t("移到工作区")}
          </K.SubTrigger>
          <K.SubContent className="workbench-action-menu">
            {moveChoices.map((workspace) => (
              <K.Item
                key={workspace.id}
                title={workspace.directory}
                disabled={busy}
                onClick={() => actions.onMove(session, workspace.id)}
              >
                <Folder />
                <span className="min-w-0 truncate">{workspace.name}</span>
              </K.Item>
            ))}
          </K.SubContent>
        </K.Sub>
      )}
      <K.Separator />
      <K.Item disabled={busy} onClick={() => actions.onArchive(session)}>
        {session.archived ? <ArchiveRestore /> : <Archive />}
        {session.archived ? t("取消归档") : t("归档")}
      </K.Item>
      <K.Item disabled={busy} variant="destructive" onClick={() => actions.onDelete(session)}>
        <Trash2 />
        {t("删除")}
      </K.Item>
    </>
  );
}

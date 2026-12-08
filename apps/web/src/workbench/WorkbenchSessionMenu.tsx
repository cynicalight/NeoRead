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
  onArchive: (session: DocumentChatSession) => void;
  onPin: (session: DocumentChatSession) => void;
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
  const ArchiveIcon = session.archived ? ArchiveRestore : Archive;
  const PinIcon = session.pinned ? PinOff : Pin;
  return (
    <>
      {!session.archived && (
        <K.Item onClick={() => actions.onPin(session)}>
          <PinIcon />
          {session.pinned ? "取消置顶" : "置顶"}
        </K.Item>
      )}
      <K.Item onClick={() => actions.onRename(session)}>
        <Pencil />
        重命名
      </K.Item>
      <K.Item disabled={forking} onClick={() => actions.onFork(session)}>
        <GitFork />
        分叉会话
      </K.Item>
      <K.Separator />
      <K.Item onClick={() => void copyText(session.id, "已复制 Session ID")}>
        <Copy />
        复制 Session ID
      </K.Item>
      <K.Separator />
      <K.Item onClick={() => actions.onArchive(session)}>
        <ArchiveIcon />
        {session.archived ? "取消归档" : "归档会话"}
      </K.Item>
      {moveChoices.length > 0 && !session.automation && (
        <K.Sub>
          <K.SubTrigger disabled={busy}>
            <FolderInput />
            移到工作区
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
    </>
  );
}

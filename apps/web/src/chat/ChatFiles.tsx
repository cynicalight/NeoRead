import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { FileText, Plus, X } from "lucide-react";
import { Button } from "@neoread/ui/components/button";
import type { ImageAttachment } from "@neoread/core";
import { ImagePreview } from "../ImagePreview";
import { t } from "../i18n";
import { chatFileAccept, chatFileStore, openChatFile } from "./chat-files";

export function AddChatFiles({
  add,
  disabled,
}: {
  add: (files: File[]) => void;
  disabled: boolean;
}) {
  const picker = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        type="file"
        hidden
        ref={picker}
        multiple
        accept={chatFileAccept}
        onChange={(event) => {
          add(Array.from(event.currentTarget.files ?? []));
          event.currentTarget.value = "";
        }}
      />
      <Button
        type="button"
        size="icon-sm"
        variant="ghost"
        className="shrink-0 rounded-full"
        aria-label={t("添加附件")}
        title={t("添加附件")}
        disabled={disabled}
        onClick={() => picker.current?.click()}
      >
        <Plus />
      </Button>
    </>
  );
}

function ChatThumbnail({ file }: { file: File }) {
  const [preview, setPreview] = useState<string>();
  const thumbnail = useCallback(
    (node: HTMLImageElement | null) => {
      if (!node) return;
      const url = URL.createObjectURL(file);
      node.src = url;
      return () => URL.revokeObjectURL(url);
    },
    [file],
  );
  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className="shrink-0 overflow-hidden"
        aria-label={t("查看附件：{{name}}", { name: file.name })}
        onClick={(event) =>
          setPreview(event.currentTarget.querySelector("img")?.src)
        }
      >
        <img
          ref={thumbnail}
          className="size-full object-cover"
          alt={file.name}
        />
      </Button>
      {preview && (
        <ImagePreview
          title={file.name}
          alt={file.name}
          src={preview}
          onClose={() => setPreview(undefined)}
        />
      )}
    </>
  );
}

export function ChatFileList({
  items,
  remove,
}: {
  items?: (ImageAttachment & { file?: File })[];
  remove?: (id: string) => void;
}) {
  const local = items?.filter((item) => item.id.startsWith("local-"));
  useSyncExternalStore(chatFileStore.subscribe, chatFileStore.version);
  const ids = local?.map((item) => item.id).join("\n") ?? "";
  useEffect(() => {
    if (ids) chatFileStore.load(ids.split("\n"));
  }, [ids]);
  if (!local?.length) return null;
  return (
    <ul className="flex flex-wrap gap-1.5 py-1">
      {local.map((item) => (
        <li
          key={item.id}
          className="flex min-w-0 max-w-full items-center gap-1 rounded-lg bg-muted px-1.5 py-1 text-xs"
        >
          {item.file && item.label === "image" ? (
            <ChatThumbnail file={item.file} />
          ) : (
            <FileText className="size-4 shrink-0" />
          )}
          {chatFileStore.canOpen(item.id) ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="h-auto min-w-0 px-0.5 py-0 font-normal"
              title={t("用默认应用打开：{{name}}", { name: item.caption })}
              onClick={() => openChatFile(item.id)}
            >
              <span className="max-w-40 truncate">{item.caption}</span>
            </Button>
          ) : (
            <span className="max-w-40 truncate" title={item.caption}>
              {item.caption}
            </span>
          )}
          {remove && (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="shrink-0"
              aria-label={t("移除附件：{{name}}", { name: item.caption })}
              onClick={() => remove(item.id)}
            >
              <X />
            </Button>
          )}
        </li>
      ))}
    </ul>
  );
}

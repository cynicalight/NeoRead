import { expect, it, vi } from "vitest";
import { toast } from "sonner";
import { reportDiagnostic } from "../diagnostics";
import {
  chatFileStore,
  chatFileInput,
  chatUploadId,
  prepareChatFiles,
  type ChatFile,
} from "./chat-files";

vi.mock("sonner", () => ({ toast: { error: vi.fn(), info: vi.fn() } }));
vi.mock("../diagnostics", () => ({ reportDiagnostic: vi.fn() }));

it("keeps draft attachments when a selection is cancelled, too large or unsupported", () => {
  const change = vi.fn();
  const input = chatFileInput([], change, false, 3);
  const note = new File(["note"], "memo.txt");
  input.add([]);
  expect(toast.error).not.toHaveBeenCalled();
  input.add([note, note]);
  input.add([new File(["data"], "archive.zip")]);
  input.add([new File([new Uint8Array(16 * 1024 * 1024 + 1)], "big.png")]);
  expect(change).not.toHaveBeenCalled();
  expect(toast.error).toHaveBeenCalledTimes(3);
  input.add([note]);
  expect(change).toHaveBeenCalledWith([
    expect.objectContaining({ file: note }),
  ]);
});

it("passes real UTF-8 content and refuses binary or oversized context instead of truncating", async () => {
  const prepare = async (content: BlobPart, context = "") => {
    let files: ChatFile[] = [];
    chatFileInput(
      [],
      (next) => {
        files = next;
      },
      false,
    ).add([new File([content], "草稿.md")]);
    return prepareChatFiles(files, context);
  };
  const [attachment] = await prepare("样例内容");
  expect(await attachment?.file.text()).toBe("样例内容");
  expect(attachment?.file.name).toBe("草稿.md");
  await expect(prepare(new Uint8Array([0xff]))).rejects.toThrow("草稿.md");
  await expect(prepare("正文", "字".repeat(86_000))).rejects.toThrow("256000");
  expect(reportDiagnostic).toHaveBeenCalledWith(
    expect.objectContaining({
      detail: "phase=utf8_decode reason=context_limit type=Error",
    }),
  );
});

it("logs the failed attachment stage without leaking the file or error message", async () => {
  const file = new File(["private content"], "private-name.txt");
  vi.spyOn(file, "arrayBuffer").mockRejectedValue(
    new TypeError("private-name.txt: private content"),
  );
  await expect(
    prepareChatFiles([{ id: "local-1", label: "file", page: 0, file }]),
  ).rejects.toThrow("private-name.txt");
  expect(reportDiagnostic).toHaveBeenLastCalledWith({
    level: "error",
    event: "chat.files.prepare_failed",
    detail: "phase=utf8_decode reason=unreadable type=TypeError",
  });
  expect(JSON.stringify(vi.mocked(reportDiagnostic).mock.calls)).not.toContain(
    "private",
  );
});

it("derives the same attachment ID as the server", async () => {
  // sha256("1:笔记 a.txt\0hello"), as readChatFile hashes the upload.
  expect(await chatUploadId(1, "笔记 a.txt", new Blob(["hello"]))).toBe(
    "local-15f2847af32193c7d81689e2c2a062c458f2386af48d24e6f4212cd2989bc0c6",
  );
});

it("links draft and sent attachments to the original file on desktop", async () => {
  const rememberChatFile = vi.fn(async () => {});
  const chatFilesKnown = vi.fn(async (ids: string[]) =>
    ids.map((id) => id === "local-saved"),
  );
  vi.stubGlobal("window", {
    neoreadDesktop: {
      openChatFile: vi.fn(),
      rememberChatFile,
      chatFilesKnown,
      chatFileHasPath: (file: File) => file.name !== "image.png",
    },
  });
  try {
    let files: ChatFile[] = [];
    const original = new File(["hello"], "笔记 a.txt");
    const pasted = new File(["png"], "image.png");
    chatFileInput([], (next) => (files = next), false).add([original, pasted]);
    const [draft, image] = files;
    expect(rememberChatFile).toHaveBeenCalledWith([draft!.id], original);
    await vi.waitFor(() => expect(chatFileStore.canOpen(draft!.id)).toBe(true));
    expect(chatFileStore.canOpen(image!.id)).toBe(false);
    vi.stubGlobal("createImageBitmap", async () => ({
      width: 1,
      height: 1,
      close() {},
    }));
    await prepareChatFiles(files);
    const sent = await chatUploadId(0, "笔记 a.txt", new Blob(["hello"]));
    expect(rememberChatFile).toHaveBeenLastCalledWith(
      [draft!.id, sent],
      original,
    );
    expect(chatFileStore.canOpen(sent)).toBe(true);
    // A sent pasted image stays plain text, and the app is not asked again.
    const sentImage = await chatUploadId(1, "image.png", pasted);
    chatFileStore.load([sent, sentImage]);
    expect(chatFileStore.canOpen(sentImage)).toBe(false);
    expect(chatFilesKnown).not.toHaveBeenCalled();
    // Messages loaded after a restart ask the app which files it recorded.
    chatFileStore.load(["local-saved", "local-other"]);
    chatFileStore.load(["local-saved"]);
    await vi.waitFor(() =>
      expect(chatFileStore.canOpen("local-saved")).toBe(true),
    );
    expect(chatFileStore.canOpen("local-other")).toBe(false);
    expect(chatFilesKnown).toHaveBeenCalledTimes(1);
  } finally {
    vi.unstubAllGlobals();
  }
});

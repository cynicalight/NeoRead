import { expect, it, vi } from "vitest";
import { toast } from "sonner";
import { reportDiagnostic } from "../diagnostics";
import { chatFileInput, prepareChatFiles, type ChatFile } from "./chat-files";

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

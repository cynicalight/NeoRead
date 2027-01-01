import { beforeEach, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { openLinkTarget } from "../store";
import { openNoteLink } from "./note-links";

vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));
vi.mock("../store", () => ({ openLinkTarget: vi.fn() }));
vi.mock("../reading-links", () => ({ openExternalLink: vi.fn() }));

const id = "d".repeat(32);
const annotation = "a".repeat(32);

beforeEach(() => vi.clearAllMocks());

it("opens a copied annotation link at its annotation and page", async () => {
  vi.mocked(openLinkTarget).mockResolvedValue(true);
  await openNoteLink(`neoread://open?id=${id}&annotation=${annotation}&page=7`);
  expect(openLinkTarget).toHaveBeenCalledWith({
    id,
    annotation,
    page: 7,
    fromNote: true,
  });
  expect(toast.error).not.toHaveBeenCalled();
});

it("reports a link whose document is gone instead of opening another", async () => {
  vi.mocked(openLinkTarget).mockResolvedValue(false);
  await openNoteLink(`neoread://open?id=${id}&annotation=${annotation}`);
  expect(toast.error).toHaveBeenCalledWith("找不到链接指向的文档");
});

it("ignores malformed links", async () => {
  for (const link of [
    "neoread://open?id=../../etc",
    `neoread://delete?id=${id}`,
    "javascript:alert(1)",
  ])
    await openNoteLink(link);
  expect(openLinkTarget).not.toHaveBeenCalled();
});

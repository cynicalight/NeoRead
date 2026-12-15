import { useEffect, useRef, useState } from "react";
import { Button } from "@neoread/ui/components/button";
import { RadioGroup, RadioGroupItem } from "@neoread/ui/components/radio-group";
import { Input } from "@neoread/ui/components/input";
import { t } from "../i18n";
import { randomUUID } from "@neoread/core";

type Candidate = { path: string; name: string };
export function EndNoteSourcePicker({
  busy,
  onConfirm,
}: {
  busy: boolean;
  onConfirm: (path: string) => void;
}) {
  const [phase, setPhase] = useState<"searching" | "found" | "manual">(
    "searching",
  );
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [path, setPath] = useState("");
  const [message, setMessage] = useState("");
  const cancel = useRef<() => void>(() => {});
  useEffect(() => {
    const desktop = window.neoreadDesktop;
    const id = randomUUID();
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const stop = () => {
      active = false;
      clearTimeout(timer);
      void desktop?.cancelEndNoteSearch?.(id).catch(() => {});
    };
    cancel.current = stop;
    if (!desktop?.findEndNoteLibraries) {
      setPhase("manual");
      setMessage(t("请填写 EndNote 文献库在本机的位置。"));
      return stop;
    }
    const manual = (message: string) => {
      if (!active) return;
      stop();
      setMessage(message);
      setPhase("manual");
    };
    timer = setTimeout(
      () => manual(t("未找到 EndNote 文献库，请手动选择或填写位置。")),
      10_000,
    );
    void desktop.findEndNoteLibraries(id).then(
      (result) => {
        if (!active) return;
        stop();
        if (result.candidates.length) {
          setCandidates(result.candidates);
          setPath(
            result.candidates.length === 1 ? result.candidates[0].path : "",
          );
          setPhase("found");
        } else {
          setMessage(t("未找到 EndNote 文献库，请手动选择或填写位置。"));
          setPhase("manual");
        }
      },
      () => manual(t("无法自动搜索，请手动选择或填写 EndNote 文献库位置。")),
    );
    return stop;
  }, []);
  const manual = () => {
    cancel.current();
    setPhase("manual");
    setMessage("");
    setPath("");
  };
  const choose = async (directory: boolean) => {
    try {
      const selected =
        await window.neoreadDesktop?.chooseEndNoteLibrary?.(directory);
      if (selected) setPath(selected);
    } catch (e) {
      setMessage((e as Error).message);
    }
  };
  return (
    <div className="grid gap-3">
      {phase === "searching" ? (
        <>
          <div role="status" className="flex items-center gap-2 text-sm">
            <progress
              aria-label={t("正在搜索 EndNote 文献库")}
              className="h-2 w-16"
            />
            {t("正在搜索 EndNote 文献库，最多 10 秒…")}
          </div>
          <Button variant="outline" onClick={manual}>
            {t("手动选择位置")}
          </Button>
        </>
      ) : (
        <form
          className="grid gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (path.trim() && !busy) onConfirm(path.trim());
          }}
        >
          {message && (
            <p role="status" className="text-sm text-muted-foreground">
              {message}
            </p>
          )}
          {phase === "found" ? (
            <>
              <p className="text-sm">
                {t("找到 {{count}} 个 EndNote 文献库，请确认要使用的库。", {
                  count: candidates.length,
                })}
              </p>
              <RadioGroup
                className="max-h-52 overflow-y-auto"
                aria-label={t("EndNote 文献库")}
                value={path}
                onValueChange={(value) => setPath(String(value))}
                disabled={busy}
              >
                {candidates.map((candidate) => (
                  <label
                    key={candidate.path}
                    className="flex min-w-0 items-start gap-2 rounded-md border p-3 text-sm"
                  >
                    <RadioGroupItem
                      value={candidate.path}
                      aria-label={candidate.name}
                    />
                    <span className="min-w-0">
                      <span className="block font-medium">
                        {candidate.name}
                      </span>
                      <span className="block break-all text-xs text-muted-foreground">
                        {candidate.path}
                      </span>
                    </span>
                  </label>
                ))}
              </RadioGroup>
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={manual}
              >
                {t("选择其他位置")}
              </Button>
            </>
          ) : (
            <>
              <label htmlFor="endnote-path" className="text-sm font-medium">
                {t("EndNote 文献库位置")}
              </label>
              <Input
                id="endnote-path"
                value={path}
                disabled={busy}
                onChange={(e) => setPath(e.target.value)}
                placeholder={t(".enl 文件、.enlp 文件包或所在目录")}
              />
              {window.neoreadDesktop?.chooseEndNoteLibrary && (
                <div className="flex gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy}
                    onClick={() => void choose(false)}
                  >
                    {t("选择文献库")}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy}
                    onClick={() => void choose(true)}
                  >
                    {t("选择目录")}
                  </Button>
                </div>
              )}
            </>
          )}
          <p className="text-xs text-muted-foreground">
            {t(
              "先在 EndNote 中保存修改并完全退出，再确认文献库。扫描不会修改 EndNote 数据。",
            )}
          </p>
          <Button type="submit" disabled={busy || !path.trim()}>
            {busy ? t("扫描中…") : t("使用这个文献库")}
          </Button>
        </form>
      )}
    </div>
  );
}

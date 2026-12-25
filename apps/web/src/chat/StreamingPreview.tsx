import { Profiler, useEffect, useRef, useState } from "react";
import { ArrowDown } from "lucide-react";
import { Button } from "@neoread/ui/components/button";
import { ScrollArea } from "@neoread/ui/components/scroll-area";
import { MessageMarkdown } from "./MessageMarkdown";
import { copyText } from "./clipboard";
import { CopyButton } from "../CopyButton";
import {
  markdownDemo,
  markdownFixture,
  sizedFixture,
  splitFixture,
  type SplitMode,
} from "./fixtures";
import { useChatScroll } from "./useChatScroll";

const svgDemo = `双栏论文应该先读完左栏，再回到右栏顶部。这里右栏的第一段被提前了。

~~~svg
<svg viewBox="0 0 600 284" xmlns="http://www.w3.org/2000/svg">
  <title>双栏论文的正确阅读顺序与译文顺序</title>
  <g font-family="sans-serif" font-size="15" text-anchor="middle">
    <rect x="1" y="1" width="274" height="282" rx="10" fill="none" stroke="var(--border)"/>
    <rect x="12" y="12" width="120" height="98" rx="5" fill="var(--muted)"/>
    <text x="72" y="66">Abstract</text>
    <rect x="144" y="74" width="120" height="198" rx="5" fill="var(--muted)"/>
    <text x="204" y="177">后续正文</text>
    <g fill="#c88719">
      <rect x="12" y="121" width="120" height="70" rx="5" fill-opacity="0.1" stroke="#c88719"/>
      <text x="72" y="161">① Introduction</text>
    </g>
    <g fill="#4788d8">
      <rect x="12" y="202" width="120" height="70" rx="5" fill-opacity="0.1" stroke="#4788d8"/>
      <text x="72" y="231">② In addition…</text><text x="72" y="252">…built for</text>
    </g>
    <g fill="var(--destructive)">
      <rect x="144" y="12" width="120" height="51" rx="5" fill-opacity="0.1" stroke="var(--destructive)"/>
      <text x="204" y="43">③ humans…</text>
    </g>
    <g text-anchor="start" font-size="18">
      <text x="320" y="45">正确阅读顺序</text>
      <text x="320" y="90" font-size="23"><tspan fill="#c88719">① 黄</tspan> → <tspan fill="#4788d8">② 蓝</tspan> → <tspan fill="var(--destructive)">③ 红</tspan></text>
      <path d="M320 123 H580" stroke="var(--border)"/>
      <text x="320" y="166">当前译文顺序</text>
      <text x="320" y="211" font-size="23"><tspan fill="#c88719">① 黄</tspan> → <tspan fill="var(--destructive)">③ 红</tspan> → <tspan fill="#4788d8">② 蓝</tspan></text>
      <text x="320" y="257" fill="var(--destructive)" font-size="15">右栏第一段被提前了</text>
    </g>
  </g>
</svg>
~~~

蓝框末尾的 **built for** 和红框开头的 **humans** 属于同一句话。`;

export default function StreamingPreview() {
  const [sample, setSample] = useState(() =>
    new URLSearchParams(location.search).get("sample") === "svg" ? "svg" : "0",
  );
  const [raw, setRaw] = useState(sample === "svg" ? svgDemo : "");
  const [running, setRunning] = useState(false);
  const [animated, setAnimated] = useState(true);
  const [dark, setDark] = useState(false);
  const [mode, setMode] = useState<SplitMode>("random");
  const size = Number(sample) || 0;
  const [run, setRun] = useState(0);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const metrics = useRef({
    commits: 0,
    reactMs: 0,
    longTasks: 0,
    longTaskMs: 0,
    terminalAt: 0,
    terminalCommitMs: 0,
  });
  const [report, setReport] = useState("");
  const scroll = useChatScroll(run);
  useEffect(() => {
    let observer: PerformanceObserver | undefined;
    if (PerformanceObserver.supportedEntryTypes.includes("longtask")) {
      observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          metrics.current.longTasks++;
          metrics.current.longTaskMs += entry.duration;
        }
      });
      observer.observe({ type: "longtask", buffered: false });
    }
    return () => {
      clearTimeout(timer.current);
      observer?.disconnect();
    };
  }, []);
  const stop = () => {
    clearTimeout(timer.current);
    metrics.current.terminalAt = performance.now();
    setRunning(false);
  };
  const start = () => {
    clearTimeout(timer.current);
    metrics.current = {
      commits: 0,
      reactMs: 0,
      longTasks: 0,
      longTaskMs: 0,
      terminalAt: 0,
      terminalCommitMs: 0,
    };
    const source = size
      ? sizedFixture(size)
      : sample === "svg"
        ? svgDemo
        : sample === "references"
          ? markdownFixture
          : markdownDemo;
    // Sized runs use 4KiB code-unit chunks, 20ms apart for a bounded, repeatable benchmark.
    const chunks =
      size && mode !== "whole"
        ? source.match(/[\s\S]{1,4096}/gu)!
        : splitFixture(source, mode);
    let i = 0,
      text = "";
    setRaw("");
    setRunning(true);
    setRun((value) => value + 1);
    const tick = () => {
      text += chunks[i++] || "";
      setRaw(text);
      if (i < chunks.length) timer.current = setTimeout(tick, 20);
      else stop();
    };
    timer.current = setTimeout(tick, 20);
  };
  return (
    <main
      className={dark ? "dark" : ""}
      style={{
        height: "100vh",
        background: "var(--background)",
        color: "var(--foreground)",
        padding: 16,
      }}
    >
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <label>
          分片{" "}
          <select
            value={mode}
            onChange={(e) => setMode(e.target.value as SplitMode)}
          >
            {["character", "word", "random", "whole"].map((value) => (
              <option key={value}>{value}</option>
            ))}
          </select>
        </label>
        <label>
          样本{" "}
          <select value={sample} onChange={(e) => setSample(e.target.value)}>
            <option value={0}>Markdown 综合示例</option>
            <option value="svg">SVG 双栏阅读顺序</option>
            <option value="references">脚注与引用边界</option>
            <option value={10240}>10KB</option>
            <option value={102400}>100KB</option>
            <option value={1048500}>接近 1MiB</option>
          </select>
        </label>
        <Button onClick={() => setAnimated(!animated)}>
          动画：{animated ? "开" : "关"}
        </Button>
        <Button onClick={() => setDark(!dark)}>深浅主题</Button>
        <Button onClick={start}>回放</Button>
        <Button onClick={stop}>停止</Button>
        <CopyButton
          label="复制原文"
          size="icon"
          variant="default"
          onCopy={() => copyText(raw)}
        />
        <Button
          onClick={() =>
            setReport(
              JSON.stringify(
                {
                  ...metrics.current,
                  bytes: new TextEncoder().encode(raw).length,
                  memory: (performance as Performance & { memory?: unknown })
                    .memory,
                  userAgent: navigator.userAgent,
                },
                null,
                2,
              ),
            )
          }
        >
          读取测量
        </Button>
      </div>
      <section
        className="ai-panel chat-thread"
        style={{
          width: "min(100%, 700px)",
          minWidth: 250,
          height: "75vh",
          resize: "horizontal",
          overflow: "hidden",
          border: "1px solid var(--border)",
          marginTop: 16,
        }}
      >
        <ScrollArea className="chat-scroll" viewportRef={scroll.viewportRef}>
          <div ref={scroll.contentRef} className="chat-messages">
            <Profiler
              id="markdown-preview"
              onRender={(_, __, duration) => {
                metrics.current.commits++;
                metrics.current.reactMs += duration;
                if (
                  metrics.current.terminalAt &&
                  !metrics.current.terminalCommitMs
                )
                  metrics.current.terminalCommitMs =
                    performance.now() - metrics.current.terminalAt;
              }}
            >
              <MessageMarkdown
                key={run}
                content={raw}
                generating={running}
                animated={animated}
              />
            </Profiler>
            <div className="chat-status">{running ? "生成中" : "已停止"}</div>
          </div>
        </ScrollArea>
        {!scroll.following && (
          <Button
            className="chat-follow"
            variant="outline"
            size="icon"
            aria-label="回到底部"
            title="回到底部"
            onClick={scroll.bottom}
          >
            <ArrowDown aria-hidden="true" />
          </Button>
        )}
      </section>
      <pre style={{ whiteSpace: "pre-wrap" }}>{report}</pre>
    </main>
  );
}

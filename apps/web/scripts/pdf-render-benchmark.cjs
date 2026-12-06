// PDF reader rendering benchmark. Runs PDFViewer with the reader's options in a
// hidden Electron window and reports, for one heavy page, how long until the
// visible pages are painted after opening, zooming and scrolling.
//
//   pnpm bench:pdf --pdf paper.pdf --page 3 [--dpr 2] [--pdfjs dir]
//                  [--out result.json] [--baseline previous.json]
//
// --pdfjs points at another pdfjs-dist package (e.g. an unpatched one from
// `npm pack`) to compare against. Numeric telemetry only; no screenshots.
const { app, BrowserWindow } = require("electron");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const argv = process.argv.slice(
  process.argv.findIndex((a) => a.endsWith("pdf-render-benchmark.cjs")) + 1,
);
const option = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : fallback;
};
const cwd = process.env.INIT_CWD || process.cwd();
const resolve = (p) => p && path.resolve(cwd, p);
const pdf = resolve(option("pdf"));
const page = Number(option("page", "1"));
const dpr = Number(option("dpr", "2"));
const hwa = !argv.includes("--no-hwa");
const pdfjs =
  resolve(option("pdfjs")) ||
  path.dirname(
    require.resolve("pdfjs-dist/package.json", {
      paths: [path.join(__dirname, "..")],
    }),
  );
const out = resolve(option("out"));
const baseline = resolve(option("baseline"));
if (!pdf || !fs.existsSync(pdf)) {
  console.error(
    "usage: pdf-render-benchmark --pdf <file> --page <n> [--dpr 2] [--pdfjs dir] [--out file] [--baseline file]",
  );
  process.exit(2);
}

app.commandLine.appendSwitch("force-device-scale-factor", String(dpr));
const work = fs.mkdtempSync(path.join(os.tmpdir(), "neoread-pdf-bench-"));
app.setPath("userData", path.join(work, "user-data"));

// Viewer options mirror apps/web/src/readers/pdf.ts.
const page_ = `<!doctype html>
<link rel="stylesheet" href="${pathToFileURL(path.join(pdfjs, "web/pdf_viewer.css"))}">
<div id="container" style="position:absolute;inset:0;overflow:auto"><div id="viewer" class="pdfViewer"></div></div>
<script type="module">
const config = ${JSON.stringify({
  pdfjs: pathToFileURL(pdfjs).href,
  pdf: pathToFileURL(pdf).href,
  page,
  hwa,
})};
const report = (value) => console.log("NEOREAD_PDF_BENCHMARK=" + JSON.stringify(value));
try {
  const pdfjsLib = globalThis.pdfjsLib = await import(config.pdfjs + "/build/pdf.mjs");
  pdfjsLib.GlobalWorkerOptions.workerSrc = config.pdfjs + "/build/pdf.worker.mjs";
  const { PDFViewer, EventBus, PDFLinkService } = await import(config.pdfjs + "/web/pdf_viewer.mjs");
  const eventBus = new EventBus();
  const linkService = new PDFLinkService({ eventBus });
  const viewer = new PDFViewer({
    container, viewer: document.getElementById("viewer"), eventBus, linkService,
    textLayerMode: 1, annotationMode: pdfjsLib.AnnotationMode.ENABLE,
    removePageBorders: true, maxCanvasPixels: 4 * 1024 * 1024, maxCanvasDim: 4096,
    imagesRightClickMinSize: -1,
  });
  linkService.setViewer(viewer);

  // Longest gap between 16 ms timer ticks: how long the main thread froze.
  let stall = 0, tick = performance.now();
  setInterval(() => { const now = performance.now(); stall = Math.max(stall, now - tick); tick = now; }, 16);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const finished = (view) => view.renderingState === 3 && (!view.detailView || view.detailView.renderingState === 3);
  // Time until every visible page and its detail canvas are painted.
  async function settle(action) {
    await wait(300);
    stall = 0; tick = performance.now();
    const start = performance.now();
    action();
    await wait(50);
    while (!viewer._getVisiblePages().views.every(({ view }) => finished(view))) {
      if (performance.now() - start > 30000) return { ms: null, stallMs: Math.round(stall) };
      await wait(10);
    }
    return { ms: Math.round(performance.now() - start), stallMs: Math.round(stall) };
  }
  const scrollTo = (n) => { container.scrollTop = viewer.getPageView(n - 1).div.offsetTop + 100; };

  const opened = performance.now();
  const doc = await pdfjsLib.getDocument({
    url: config.pdf,
    enableHWA: config.hwa,
    enableWebGPU: config.hwa,
  }).promise;
  const firstPaint = new Promise((r) => eventBus.on("pagerendered", r, { once: true }));
  viewer.setDocument(doc);
  linkService.setDocument(doc);
  await firstPaint;
  const result = { firstPaintMs: Math.round(performance.now() - opened) };
  viewer.currentScale = 1;
  await settle(() => {});
  const last = doc.numPages;
  const target = Math.min(config.page, last);

  result.pagePaint = await settle(() => scrollTo(target));
  result.zoom = [];
  for (const scale of [1.5, 1, 1.5, 1, 1.25, 1.5, 1.1, 1])
    result.zoom.push({ scale, ...(await settle(() => { viewer.currentScale = scale; scrollTo(target); })) });
  result.zoomedScroll = [{ step: "zoom 285%", ...(await settle(() => { viewer.currentScale = 2.85; scrollTo(target); })) }];
  for (const n of [1, target, Math.min(target + 3, last), 1, target])
    result.zoomedScroll.push({ step: "page " + n, ...(await settle(() => scrollTo(n))) });
  report({ ok: true, result });
} catch (error) {
  report({ ok: false, error: String(error?.stack || error) });
}
</script>`;
const html = path.join(work, "bench.html");
fs.writeFileSync(html, page_);

function flatten(result) {
  const rows = [
    ["firstPaintMs", result.firstPaintMs],
    ["pagePaint", result.pagePaint.ms],
  ];
  // Steps repeat scales and pages; number them so each compares to its own run.
  result.zoom.forEach((z, i) => rows.push([`zoom ${i + 1}: ${z.scale}`, z.ms]));
  result.zoomedScroll.forEach((s, i) =>
    rows.push([`zoomed ${i + 1}: ${s.step}`, s.ms]),
  );
  return rows;
}

app
  .whenReady()
  .then(async () => {
    const pkg = JSON.parse(
      fs.readFileSync(path.join(pdfjs, "package.json"), "utf8"),
    );
    const window = new BrowserWindow({
      show: false,
      width: 1000,
      height: 1100,
      webPreferences: {
        backgroundThrottling: false,
        webSecurity: false,
        sandbox: true,
        contextIsolation: true,
      },
    });
    const message = await new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("benchmark timeout")),
        600000,
      );
      window.webContents.on("console-message", (event) => {
        const text = event.message;
        if (text.startsWith("NEOREAD_PDF_BENCHMARK=")) {
          clearTimeout(timer);
          resolve(JSON.parse(text.slice("NEOREAD_PDF_BENCHMARK=".length)));
        } else if (event.level === "error") console.error(text);
      });
      window.loadFile(html).catch(reject);
    });
    if (!message.ok) throw new Error(message.error);
    const report = {
      machine: os.cpus()[0].model,
      arch: os.arch(),
      electron: process.versions.electron,
      dpr,
      pdfjs: `${pkg.version} ${fs.realpathSync(pdfjs)}`,
      pdf: path.basename(pdf),
      page,
      ...message.result,
    };
    console.log(JSON.stringify(report, null, 2));
    if (out) fs.writeFileSync(out, JSON.stringify(report, null, 2) + "\n");
    if (baseline) {
      const before = new Map(
        flatten(JSON.parse(fs.readFileSync(baseline, "utf8"))),
      );
      console.log("\n| metric | baseline ms | current ms |\n|---|---|---|");
      for (const [name, ms] of flatten(report))
        console.log(
          `| ${name} | ${before.has(name) ? (before.get(name) ?? "timeout") : "-"} | ${ms ?? "timeout"} |`,
        );
    }
    window.destroy();
    app.quit();
  })
  .catch((error) => {
    console.error(error);
    app.exit(1);
  })
  .finally(() => fs.rmSync(work, { recursive: true, force: true }));
app.on("window-all-closed", () => {});

// PDF engine benchmark. Compares pdf.js builds (e.g. NeoRead's patched
// pdfjs-dist, an unpatched one, or the build bundled with Zotero) on whole
// documents in a hidden Electron window, without any viewer:
//
//   open    getDocument until the document is ready
//   parse   getOperatorList for every page (content stream parsing in the worker)
//   text    getTextContent for every page
//   first   open + first render of page 1
//   paint   second render of every page: canvas drawing only, operator list cached
//
//   pnpm bench:pdf-engine --pdf a.pdf [--pdf b.pdf] [--engine name=dir ...]
//                         [--rounds 3] [--scale 2] [--out result.json]
//
// An engine directory holds build/pdf.mjs and build/pdf.worker.mjs; cmaps,
// standard_fonts, wasm and iccs are looked up next to build/ or under web/.
// Without --engine, the installed (patched) pdfjs-dist runs as "neoread".
// Each page time is the median across rounds; every round loads each engine
// in a fresh renderer process. Numeric telemetry only; no screenshots.
const { app, BrowserWindow } = require("electron");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const argv = process.argv.slice(
  process.argv.findIndex((a) => a.endsWith("pdf-engine-benchmark.cjs")) + 1,
);
const options = (name) =>
  argv.flatMap((a, i) =>
    a === `--${name}` && argv[i + 1] ? [argv[i + 1]] : [],
  );
const option = (name, fallback) => options(name).at(-1) ?? fallback;
const cwd = process.env.INIT_CWD || process.cwd();
const resolve = (p) => path.resolve(cwd, p);

const pdfs = options("pdf").map(resolve);
const engines = options("engine").map((spec) => {
  const at = spec.indexOf("=");
  return { name: spec.slice(0, at), dir: resolve(spec.slice(at + 1)) };
});
if (!engines.length)
  engines.push({
    name: "neoread",
    dir: path.dirname(
      require.resolve("pdfjs-dist/package.json", {
        paths: [path.join(__dirname, "..")],
      }),
    ),
  });
const rounds = Number(option("rounds", "3"));
const scale = Number(option("scale", "2"));
const out = option("out") && resolve(option("out"));
for (const file of pdfs.length ? pdfs : [undefined])
  if (!file || !fs.existsSync(file)) {
    console.error(
      "usage: pnpm bench:pdf-engine --pdf <file.pdf> [--pdf ...] [--engine name=dir ...] [--rounds 3] [--scale 2] [--out result.json]",
    );
    process.exit(2);
  }
for (const engine of engines)
  if (!fs.existsSync(path.join(engine.dir, "build/pdf.mjs"))) {
    console.error(`${engine.name}: no build/pdf.mjs in ${engine.dir}`);
    process.exit(2);
  }

function assets(dir) {
  const find = (name) =>
    [path.join(dir, name), path.join(dir, "web", name)].find((p) =>
      fs.existsSync(p),
    );
  const url = (name) => {
    const found = find(name);
    return found && pathToFileURL(found).href + "/";
  };
  return {
    pdfjs: pathToFileURL(dir).href,
    cMapUrl: url("cmaps"),
    standardFontDataUrl: url("standard_fonts"),
    wasmUrl: url("wasm"),
    iccUrl: url("iccs"),
  };
}

const work = fs.mkdtempSync(path.join(os.tmpdir(), "neoread-pdf-engine-"));
app.setPath("userData", path.join(work, "user-data"));
const html = path.join(work, "bench.html");
fs.writeFileSync(
  html,
  `<!doctype html><script type="module">
const config = JSON.parse(decodeURIComponent(location.hash.slice(1)));
const report = (value) => console.log("NEOREAD_PDF_ENGINE=" + JSON.stringify(value));
try {
  const pdfjsLib = await import(config.pdfjs + "/build/pdf.mjs");
  pdfjsLib.GlobalWorkerOptions.workerSrc = config.pdfjs + "/build/pdf.worker.mjs";
  const load = () => pdfjsLib.getDocument({
    url: config.pdf, cMapPacked: true, cMapUrl: config.cMapUrl,
    standardFontDataUrl: config.standardFontDataUrl, wasmUrl: config.wasmUrl, iccUrl: config.iccUrl,
  });
  const time = async (work) => { const start = performance.now(); await work(); return performance.now() - start; };
  const render = async (page) => {
    const viewport = page.getViewport({ scale: config.scale });
    const canvas = document.createElement("canvas");
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    const ms = await time(() => page.render({ canvas, canvasContext: canvas.getContext("2d"), viewport }).promise);
    canvas.width = canvas.height = 0;
    return ms;
  };

  // Parsing and text extraction on one load, rendering on a fresh one, so the
  // first render of each page parses its content stream again.
  let doc;
  const result = { pages: [] };
  const parseTask = load();
  result.openMs = await time(async () => { doc = await parseTask.promise; });
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    result.pages.push({
      parseMs: await time(() => page.getOperatorList()),
      textMs: await time(() => page.getTextContent()),
    });
  }
  await parseTask.destroy();

  const renderTask = load();
  const started = performance.now();
  doc = await renderTask.promise;
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const entry = result.pages[n - 1];
    entry.renderMs = await render(page);
    if (n === 1) result.firstMs = performance.now() - started;
    entry.paintMs = await render(page);
  }
  await renderTask.destroy();
  report({ ok: true, version: pdfjsLib.version, result });
} catch (error) {
  report({ ok: false, error: String(error?.stack || error) });
}
</script>`,
);

function runOnce(engine, pdf) {
  return new Promise((done, fail) => {
    const window = new BrowserWindow({
      show: false,
      webPreferences: { backgroundThrottling: false, webSecurity: false },
    });
    const timer = setTimeout(
      () => {
        window.destroy();
        fail(new Error(`timeout: ${engine.name} ${path.basename(pdf)}`));
      },
      30 * 60 * 1000,
    );
    window.webContents.on("console-message", (event) => {
      if (!event.message.startsWith("NEOREAD_PDF_ENGINE=")) return;
      clearTimeout(timer);
      window.destroy();
      const value = JSON.parse(
        event.message.slice("NEOREAD_PDF_ENGINE=".length),
      );
      if (value.ok) done(value);
      else
        fail(new Error(`${engine.name} ${path.basename(pdf)}: ${value.error}`));
    });
    const config = {
      ...assets(engine.dir),
      pdf: pathToFileURL(pdf).href,
      scale,
    };
    window.loadURL(
      pathToFileURL(html).href +
        "#" +
        encodeURIComponent(JSON.stringify(config)),
    );
  });
}

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};
const sum = (values) => values.reduce((a, b) => a + b, 0);
const round = (ms) => Math.round(ms);

function summarize(runs) {
  const pages = runs[0].result.pages.map((_, i) => {
    const page = {};
    for (const key of ["parseMs", "textMs", "renderMs", "paintMs"])
      page[key] = median(runs.map((r) => r.result.pages[i][key]));
    return page;
  });
  const total = (key) => round(sum(pages.map((p) => p[key])));
  const paints = pages.map((p) => p.paintMs);
  return {
    version: runs[0].version,
    openMs: round(median(runs.map((r) => r.result.openMs))),
    parseMs: total("parseMs"),
    textMs: total("textMs"),
    firstMs: round(median(runs.map((r) => r.result.firstMs))),
    renderMs: total("renderMs"),
    paintMs: total("paintMs"),
    paintP50Ms: round(median(paints)),
    paintMaxMs: round(Math.max(...paints)),
    slowestPage: paints.indexOf(Math.max(...paints)) + 1,
    pages: pages.map((p) =>
      Object.fromEntries(Object.entries(p).map(([k, v]) => [k, round(v)])),
    ),
  };
}

app
  .whenReady()
  .then(async () => {
    const machine = {
      cpu: os.cpus()[0].model,
      arch: os.arch(),
      os: `${os.platform()} ${os.release()}`,
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      scale,
      rounds,
    };
    console.log(JSON.stringify(machine));
    const runs = new Map();
    // Alternate engines within each round so drift affects all of them alike.
    for (let r = 1; r <= rounds; r++)
      for (const pdf of pdfs)
        for (const engine of engines) {
          const key = `${pdf}\n${engine.name}`;
          const value = await runOnce(engine, pdf);
          runs.set(key, [...(runs.get(key) ?? []), value]);
          console.error(`round ${r}: ${engine.name} ${path.basename(pdf)}`);
        }

    const results = pdfs.map((pdf) => ({
      pdf: path.basename(pdf),
      engines: Object.fromEntries(
        engines.map((e) => [e.name, summarize(runs.get(`${pdf}\n${e.name}`))]),
      ),
    }));
    const columns = [
      "openMs",
      "parseMs",
      "textMs",
      "firstMs",
      "paintMs",
      "paintMaxMs",
    ];
    for (const { pdf, engines: byEngine } of results) {
      console.log(`\n${pdf}`);
      console.table(
        Object.fromEntries(
          Object.entries(byEngine).map(([name, s]) => [
            `${name} ${s.version}`,
            Object.fromEntries(columns.map((c) => [c, s[c]])),
          ]),
        ),
      );
    }
    if (out)
      fs.writeFileSync(
        out,
        JSON.stringify({ machine, results }, null, 2) + "\n",
      );
    app.quit();
  })
  .catch((error) => {
    console.error(error);
    app.exit(1);
  })
  .finally(() => fs.rmSync(work, { recursive: true, force: true }));
app.on("window-all-closed", () => {});

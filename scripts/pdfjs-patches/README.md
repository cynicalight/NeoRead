# pdfjs-dist 补丁

`patches/pdfjs-dist@<version>.patch` 由 `features/` 里的功能补丁生成，不要直接手改。每个功能一个 `.diff`，按文件名顺序叠加：

| 文件                                      | 作用                                                                                                           | 依赖   |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ------ |
| `01-object-colors-and-render-races.diff`  | 深色 / 纸张主题的对象配色；过期渲染任务不覆盖新画面；隐藏阅读器不改根元素样式                                  | —      |
| `02-knockout-groups.diff`                 | knockout 透明组按普通组绘制，不再每组分配两块离屏 canvas                                                       | —      |
| `03-group-alpha-in-place.diff`            | 整体带透明度的组直接画在页面上，透明度乘进组内对象                                                             | —      |
| `04-canvas-density-cache.diff`            | 慢页按像素密度缓存画好的 canvas，缩放回已画过的比例直接换图                                                    | 01     |
| `05-render-queue-and-text-layer.diff`     | 取消重画时保留旧画面；页面画完就继续下一页，文字层等队列空闲再取；不重复提取文字                               | 01、04 |
| `06-annotation-layer-reuse-inflight.diff` | 缩放时保留尚未返回的批注层并复用它的请求；每次取批注在 worker 里和整页文字提取一样慢，重复请求会堵住后面所有页 | —      |
| `07-keep-recent-detail-views.diff`        | 放大后最近离开视口的 4 页保留局部高清图，滚回来不再重画                                                        | —      |
| `08-stable-page-size.diff`                | 页面尺寸固定按 1px 取整，不再随 canvas 倍率变化；模糊图换成高清图时页面不位移                                  | —      |
| `09-webgpu-device-lost.diff`              | WebGPU 设备丢失或绘制抛错时重置单例并当帧回退 CPU 网格绘制，下次打开文档自动重建设备                           | —      |
| `10-fixed-scale-text-layer.diff`          | 带 `data-fixed-scale` 的文字层缩放时不重新测量、不隐藏；阅读器固定其比例变量，只改一个 transform               | —      |

02、03 改变绘制结果：只有同一组内互相重叠的半透明对象颜色略深。其余补丁不改画面。

## 修改补丁

1. 在 `pnpm patch pdfjs-dist@<version>` 打开的目录里改代码，`pnpm patch-commit` 生成新补丁。
2. 把这次的改动单独 diff 出来，放进对应的 `features/*.diff`（或新增一个），文件路径用 `a/build/pdf.mjs` 这种形式。
3. `pnpm pdfjs:patch` 确认 `features/` 能逐字节生成提交的补丁文件。

## 升级 pdfjs-dist

```sh
pnpm pdfjs:patch --version <新版本> --write
```

脚本从 npm 下载原版包，按内容（不按行号）定位每个 hunk 并替换。上游没改的地方会直接应用。上游改过的 hunk 会逐条列出 `功能文件 + 目标文件 + hunk`，只需移植列出的那几处：改好对应的 `.diff` 后重跑，全部通过才会写出 `patches/pdfjs-dist@<新版本>.patch`。前面的 hunk 失败时，依赖它的后续 hunk 也会跟着失败，先修排在前面的。

之后把 `pnpm-workspace.yaml` 的 `patchedDependencies` 和各 `package.json` 里的版本号改成新版本，执行 `pnpm install`，再用基准测试对比升级前后（见下）。上游已修好的问题，直接删掉对应的功能补丁。

## 基准测试

```sh
pnpm bench:pdf --pdf <文件.pdf> --page <慢页页码> --out after.json [--baseline before.json] [--pdfjs <另一个 pdfjs-dist 目录>] [--dpr 2]
```

在隐藏的 Electron 窗口里用阅读器的 `PDFViewer` 参数打开 PDF，测这几项从操作到可见页面（含局部高清图）都画完的毫秒数：首页出图、滚到慢页、在慢页上来回缩放、放大到 285% 后上下滚动。`stallMs` 是期间主线程最长卡顿。`--pdfjs` 指向用 `npm pack pdfjs-dist@<版本>` 解出的原版目录，可以和打了补丁的版本对比；`--baseline` 输出两次结果的对照表。

```sh
pnpm bench:pdf-engine --pdf <文件.pdf> [--pdf ...] --engine <名称>=<pdf.js 目录> [--engine ...] [--rounds 5] [--scale 2] [--out result.json]
```

不经过阅读器，直接比较几套 pdf.js 引擎处理整篇文档的耗时：打开文档、逐页 `getOperatorList`（解析内容流）、逐页 `getTextContent`、首页出图，以及缓存操作列表后每页重画一次的纯绘制时间。每轮都给每个引擎开新的渲染进程，每页取各轮中位数。`--engine` 的目录里需要有 `build/pdf.mjs`；Zotero 的 pdf.js 可以用 `unzip -q /Applications/Zotero.app/Contents/Resources/app/omni.ja 'resource/reader/pdf/*' -d zotero` 解出，目录是 `zotero/resource/reader/pdf`。

仓库里不放测试 PDF。慢页样本用矢量图密集的论文页，例如 Nature Neuroscience《A neural architecture for imagined and overt speech motor dynamics》（doi:10.1038/s41593-026-02456-0）第 3 页。

export const sampleNote = `# 核心贡献

作者把攻击拆成 **多轮自适应** 的 <span style="color:#e8746b">token</span> 替换，从而绕过检测器。

## 疑问

**疑问**：检测阈值是否在==每一轮==重新校准？见 [GPTZero](https://gptzero.me) 的误报率。

<mark style="background-color:#6cc58c">阈值只校准一次</mark>，和第 1 页的说法矛盾。

### 待办

- *复现* Table 3
- ~~对比旧版~~ \`baseline\`
- <span style="color:#5b9fe8">蓝色文字</span> 与 <mark>默认高亮</mark>
- 白名单外的 <span onclick="x">HTML</span> 原样显示
`;

/** A note of at least `chars` UTF-16 units, mixing every live-preview form. */
export function largeNote(chars = 100_000) {
  const block = (n: number) =>
    `## 第 ${n} 节\n\n` +
    `第 ${n} 段：**多轮自适应**的篡改框架通过==逐轮重写==绕过检测器，` +
    `<span style="color:#e8746b">关键 token</span> 的选择依赖 [代理模型](https://example.com/${n}) 的梯度。` +
    `阈值在留出集上只校准一次，之后保持不变；这与第 ${n} 页的说法是否矛盾，需要对照附录再确认一次。\n\n`;
  const parts: string[] = [];
  let length = 0;
  for (let n = 1; length < chars; n++) {
    const text = block(n);
    parts.push(text);
    length += text.length;
  }
  return parts.join("");
}

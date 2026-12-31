import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const html = await readFile(new URL("../public/index.html", import.meta.url), "utf8");

// 取出每个主题的 CSS 变量：:root 基础块里的组件默认值 + 主题块，并把 var(--x) 展开成实际颜色
export function themes(source) {
  const css = source.slice(source.indexOf("<style>"), source.indexOf("</style>"));
  const blocks = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].map(([, selector, body]) => ({
    selector,
    vars: Object.fromEntries([...body.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()])),
  }));
  // :root 基础块（不带主题选择器）里的组件默认值对所有主题生效
  const base = Object.assign(
    {},
    ...blocks.filter((b) => b.selector.trimEnd().endsWith(":root") && !b.selector.includes("data-theme=")).map((b) => b.vars),
  );
  const found = {};
  for (const b of blocks) {
    if (!b.vars.canvas) continue;
    const names = [...b.selector.matchAll(/data-theme="([a-z]+)"/g)].map((m) => m[1]);
    if (b.selector.includes(":root")) names.push("paper");
    for (const name of names) found[name] = { ...base, ...found[name], ...b.vars };
  }
  for (const t of Object.values(found)) {
    for (let pass = 0; pass < 4; pass++) {
      for (const [k, v] of Object.entries(t)) t[k] = v.replace(/var\(--([\w-]+)\)/g, (_, name) => t[name] ?? `var(--${name})`);
    }
  }
  return found;
}

function rgb(color) {
  if (color === "transparent") return [0, 0, 0, 0];
  let m;
  if ((m = color.match(/^#([0-9a-f]{6})$/i)))
    return [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16) / 255).concat(1);
  if ((m = color.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/)))
    return [m[1], m[2], m[3]].map(Number).map((v) => v / 255).concat(m[4] === undefined ? 1 : Number(m[4]));
  throw new Error(`无法解析颜色：${color}`);
}

const over = (top, below) => top.slice(0, 3).map((v, i) => v * top[3] + below[i] * (1 - top[3])).concat(1);
const luminance = (c) =>
  c.slice(0, 3).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
const ratio = (a, b) => (Math.max(luminance(a), luminance(b)) + 0.05) / (Math.min(luminance(a), luminance(b)) + 0.05);

const palette = themes(html);

for (const [name, t] of Object.entries(palette)) {
  test(`主题「${name}」的文字与控件对比度达标`, () => {
    const canvas = rgb(t.canvas);
    const panel = rgb(t.panel);
    // 透明面板（极简主题）按画布算
    const surface = panel[3] === 1 ? panel : over(panel, canvas);
    // 正文和次要文字只保证在面板上可读；画布上的文字由 on-canvas 两个变量负责
    const checks = [
      [t["on-canvas"], canvas, 4.5, "画布上的正文"],
      [t["on-canvas-muted"], canvas, 4.5, "画布上的次要文字"],
      [t.ink, surface, 4.5, "面板上的正文"],
      [t.muted, surface, 4.5, "面板上的次要文字"],
      [t.accent, t.bar ? rgb(t.bar) : canvas, 4.5, "强调色文字"],
      [t["btn-ink"], rgb(t["btn-bg"]), 4.5, "按钮文字"],
      [t["input-ink"], rgb(t["input-bg"]), 4.5, "输入框文字"],
      [t["chip-ink"], rgb(t["chip-bg"]), 4.5, "未选中的主题按钮"],
      [t["chip-on-ink"], rgb(t["chip-on-bg"]), 4.5, "选中的主题按钮"],
      [t["err-fg"], over(rgb(t["err-bg"]), surface), 4.5, "错误提示"],
      [t["err-fg"], surface, 4.5, "面板上的错误提示"],
      [t["field-line"], surface, 3, "输入框边框"],
    ];
    for (const [foreground, background, min, what] of checks) {
      const measured = ratio(rgb(foreground), background);
      assert.ok(measured >= min, `${what} ${measured.toFixed(2)}:1，低于 ${min}:1`);
    }
  });
}

test("主题单选框、样式表、首屏脚本三处列出的主题一致", () => {
  const inCss = Object.keys(palette).sort();
  const inHtml = [...html.matchAll(/name="theme" value="([a-z]+)"/g)].map((m) => m[1]).sort();
  const inBoot = [...html.match(/\[([^\]]+)\]\.indexOf\(theme\)/)[1].matchAll(/"([a-z]+)"/g)].map((m) => m[1]).sort();
  assert.deepEqual(inHtml, inCss);
  assert.deepEqual(inBoot, inCss);
});

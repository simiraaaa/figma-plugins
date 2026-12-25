/**
 * local-bridge の「AI に画像を渡さない」の検査
 *
 * 実行: npm test
 * SVG の中の画像の塗りつぶしと、figma を素のオブジェクトで差し替えた書き出し (dump) を通して、
 * 画像の中身がどこからも出ないことを見る。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildSync } from "esbuild";
// 実行するのは esbuild 産物、型は同じソースから取る(産物側は型を持たない)
import * as maskDist from "../plugins/local-bridge/dist/mask.mjs";

const { maskSvgImages } = maskDist as unknown as typeof import("../plugins/local-bridge/src/mask.ts");

const SECRET = "SECRETPIXELS";
const DATA = `data:image/png;base64,${SECRET}`;

test("SVG の画像を同じ大きさの灰色の四角に置き換え、ほかの要素はそのまま残す", () => {
  const svg =
    '<svg><rect fill="url(#p)"/><path d="M0 0" fill="black"/><defs><pattern id="p"><use xlink:href="#i" transform="scale(0.01)"/></pattern>' +
    `<image id="i" width="64" height="32" preserveAspectRatio="none" xlink:href="${DATA}"/></defs></svg>`;
  assert.equal(
    maskSvgImages(svg),
    '<svg><rect fill="url(#p)"/><path d="M0 0" fill="black"/><defs><pattern id="p"><use xlink:href="#i" transform="scale(0.01)"/></pattern>' +
      '<rect fill="#c8c8c8" id="i" width="64" height="32"/></defs></svg>'
  );
});

test("画像が複数・閉じタグつき・href だけの形でも、画像の中身を残さない", () => {
  const masked = maskSvgImages(
    `<svg><image width="1" height="2" href="${DATA}"></image><g/><image x="3" xlink:href="${DATA}" width="4" height="5"/></svg>`
  );
  assert.equal(
    masked,
    '<svg><rect fill="#c8c8c8" width="1" height="2"></rect><g/><rect fill="#c8c8c8" x="3" width="4" height="5"/></svg>'
  );
});

test("画像の無い SVG は変えない", () => {
  const svg = '<svg><rect data-figma-bg-blur-radius="4" fill="#fff"/></svg>';
  assert.equal(maskSvgImages(svg), svg);
});

test("負例: 置き換えられない形で画像が残る SVG は、返さずに throw する", () => {
  const cases = [
    `<svg><image width="1" height="1" href='${DATA}'/></svg>`,
    `<svg><filter><feImage href="${DATA}"/></filter></svg>`,
    `<svg><foreignObject><div style="background:url(${DATA})"/></foreignObject></svg>`,
    `<svg><image width="1" href="${DATA}"`,
  ];
  for (const svg of cases) assert.throws(() => maskSvgImages(svg), /画像を塗りつぶせない/, svg);
});

// ---------------------------------------------------------------------------
// 書き出し (dump) を通した確かめ
// ---------------------------------------------------------------------------

const root = path.resolve(import.meta.dirname, "..");
/** dump.ts の型は、拡張子の無い import をテスト側の tsc が拒むので取り込めない。ここで使う分だけ書く */
type DumpFn = (
  target: { roots: unknown[]; source: string; scope: string },
  scale: number,
  images?: string,
  mask?: { maskSvg(svg: string): string; rasterize(svg: string, width: number, height: number): Promise<Uint8Array> }
) => Promise<{ type: string; payload?: { zip: Uint8Array } }>;

async function loadDump(): Promise<{ dump: DumpFn }> {
  const built = buildSync({
    entryPoints: [path.join(root, "plugins/structure-dump/src/dump.ts")],
    bundle: true,
    format: "esm",
    write: false,
    target: "es2020",
    loader: { ".md": "text" },
  });
  return (await import("data:text/javascript;base64," + Buffer.from(built.outputFiles[0].text).toString("base64"))) as {
    dump: DumpFn;
  };
}

const { dump } = await loadDump();
const bytes = (text: string) => new TextEncoder().encode(text);

interface FakeNode extends Record<string, unknown> {
  id: string;
  exported: string[];
}

function fakeFrame(id: string, name: string, extra: Record<string, unknown>, svg = "<svg/>"): FakeNode {
  const node: FakeNode = {
    id,
    name,
    type: "FRAME",
    visible: true,
    parent: null,
    x: 0,
    y: 0,
    width: 100.4,
    height: 50,
    absoluteTransform: [
      [1, 0, 0],
      [0, 1, 0],
    ],
    absoluteBoundingBox: null,
    absoluteRenderBounds: null,
    exported: [],
    exportAsync: async (settings: { format: string }) => {
      node.exported.push(settings.format);
      if (settings.format === "SVG_STRING") return svg;
      return bytes(`${settings.format}:${name}:${SECRET}`);
    },
    ...extra,
  };
  return node;
}

/** 画像の塗りを持つ画面・持たない画面・線の絵に画像が混ざったアイコンの画面を書き出す */
function setup() {
  const image = { type: "IMAGE", imageHash: "hash1", scaleMode: "FILL" };
  const photo = fakeFrame("1:1", "Photo", { fills: [image] }, `<svg><image width="9" height="9" href="${DATA}"/><path d="M1 1"/></svg>`);
  const plain = fakeFrame("1:2", "Plain", { fills: [{ type: "SOLID", color: { r: 1, g: 1, b: 1 } }] });
  const icon = fakeFrame(
    "2:1",
    "icon",
    { type: "VECTOR", strokes: [image] },
    `<svg><image width="7" height="7" href="${DATA}"/></svg>`
  );
  // 文字も置く (図形だけの枠は、枠ごと 1 つの SVG になる)
  const label = fakeFrame("2:2", "label", { type: "TEXT", characters: "x" });
  const withIcon = fakeFrame("1:3", "WithIcon", { children: [icon, label] }, "<svg><g/></svg>");
  let imageReads = 0;
  (globalThis as { figma?: unknown }).figma = {
    mixed: Symbol("mixed"),
    root: { name: "Design" },
    ui: { postMessage: () => {} },
    variables: { getLocalVariablesAsync: async () => [], getLocalVariableCollectionsAsync: async () => [] },
    getLocalPaintStylesAsync: async () => [],
    getLocalTextStylesAsync: async () => [],
    getLocalEffectStylesAsync: async () => [],
    getLocalGridStylesAsync: async () => [],
    getImageByHash: () => ({
      getBytesAsync: async () => {
        imageReads += 1;
        return bytes(SECRET);
      },
    }),
  };
  const roots = [photo, plain, withIcon];
  const target = { roots, source: "nodes", scope: "nodes" };
  return { photo, plain, icon, withIcon, target, imageReads: () => imageReads };
}

/** 書き出した ZIP の、パス → 中身の文字 */
function filesOf(outcome: Awaited<ReturnType<DumpFn>>): Map<string, string> {
  assert.ok(outcome.payload, `書き出せなかった: ${outcome.type}`);
  const zipPath = path.join(mkdtempSync(path.join(tmpdir(), "local-bridge-mask-")), "out.zip");
  writeFileSync(zipPath, outcome.payload.zip);
  const script =
    "import json, sys, zipfile; z = zipfile.ZipFile(sys.argv[1]); " +
    "json.dump({n: z.read(n).decode('utf-8') for n in z.namelist()}, sys.stdout)";
  const files = JSON.parse(execFileSync("python3", ["-c", script, zipPath], { encoding: "utf8" })) as Record<string, string>;
  return new Map(Object.entries(files));
}

test("負例: 画像を渡さない書き出しでは、元画像・画面の png・アイコンの SVG のどこにも画像の中身が入らない", async () => {
  const { photo, plain, withIcon, target, imageReads } = setup();
  const drawn: { svg: string; width: number; height: number }[] = [];
  const files = filesOf(
    await dump(target, 2, "both", {
      maskSvg: maskSvgImages,
      rasterize: async (svg, width, height) => {
        drawn.push({ svg, width, height });
        return bytes(`drawn:${svg}`);
      },
    })
  );
  const plainPng = files.get("Plain.1-2.png");
  for (const [name, text] of files) {
    if (name !== "Plain.1-2.png") assert.equal(text.includes(SECRET), false, `${name} に画像の中身が入っている`);
  }
  assert.equal(imageReads(), 0, "元画像を読んだ");
  assert.equal([...files.keys()].some((name) => /^assets\/[^/]+$/.test(name)), false);
  // 画像を含む画面は Figma の png を 1 度も作らず、塗りつぶした SVG から描く。大きさは枠 × 倍率
  assert.deepEqual(photo.exported, ["SVG_STRING"]);
  assert.deepEqual(withIcon.exported, ["SVG_STRING"]);
  assert.equal(files.get("Photo.1-1.png"), 'drawn:<svg><rect fill="#c8c8c8" width="9" height="9"/><path d="M1 1"/></svg>');
  assert.deepEqual([drawn[0].width, drawn[0].height], [201, 100]);
  assert.equal(files.get("assets/svg/2-1.svg"), '<svg><rect fill="#c8c8c8" width="7" height="7"/></svg>');
  // 画像の無い画面は、これまでどおり Figma の png
  assert.deepEqual(plain.exported, ["PNG"]);
  assert.equal(plainPng, `PNG:Plain:${SECRET}`);
  const index = JSON.parse(files.get("index.json") as string);
  assert.deepEqual(index.meta.maskedFrames, ["1:1", "1:3"]);
  assert.deepEqual(index.assets, {});
});

test("負例: 描画に失敗した画面は、Figma の png に落とさず、png なしで警告に残す", async () => {
  const { photo, target } = setup();
  const files = filesOf(
    await dump(target, 2, "both", {
      maskSvg: maskSvgImages,
      rasterize: async () => {
        throw new Error("描けない");
      },
    })
  );
  assert.deepEqual(photo.exported, ["SVG_STRING"]);
  assert.equal(files.has("Photo.1-1.png"), false);
  const index = JSON.parse(files.get("index.json") as string);
  assert.ok(index.meta.warnings.includes("スクリーンショット失敗: Photo (1:1): 描けない"), index.meta.warnings.join("\n"));
  assert.deepEqual(index.meta.maskedFrames, []);
  assert.equal(files.has("Plain.1-2.png"), true);
});

test("画像を渡す書き出し (既定) は変わらない: 元画像と Figma の png を出し、meta.maskedFrames は付かない", async () => {
  const { photo, target, imageReads } = setup();
  const files = filesOf(await dump(target, 2));
  assert.deepEqual(photo.exported, ["PNG"]);
  assert.equal(imageReads(), 1);
  assert.equal(files.get("assets/hash1.bin"), SECRET);
  assert.equal("maskedFrames" in JSON.parse(files.get("index.json") as string).meta, false);
});

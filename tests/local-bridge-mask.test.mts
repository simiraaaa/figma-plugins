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
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createContext, runInContext } from "node:vm";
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

/** Figma の png と SVG のファイルには、画像の中身が入るものとする (画像を持たない画面は hasPixels を false にする) */
function fakeFrame(
  id: string,
  name: string,
  extra: Record<string, unknown>,
  svg = "<svg/>",
  hasPixels = true
): FakeNode {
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
      return bytes(`${settings.format}:${name}${hasPixels ? `:${SECRET}` : ""}`);
    },
    ...extra,
  };
  return node;
}

const WHITE = { type: "SOLID", color: { r: 1, g: 1, b: 1 } };
const IMAGE = { type: "IMAGE", imageHash: "hash1", scaleMode: "FILL" };

/** 画像の塗りを持つ画面・持たない画面・線の絵に画像が混ざったアイコンの画面を書き出す */
function setup() {
  const photo = fakeFrame("1:1", "Photo", { fills: [IMAGE] }, `<svg><image width="9" height="9" href="${DATA}"/><path d="M1 1"/></svg>`);
  const plain = fakeFrame("1:2", "Plain", { fills: [WHITE] }, "<svg/>", false);
  const icon = fakeFrame(
    "2:1",
    "icon",
    { type: "VECTOR", strokes: [IMAGE] },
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

function assertNoSecret(files: Map<string, string>): void {
  for (const [name, text] of files) assert.equal(text.includes(SECRET), false, `${name} に画像の中身が入っている`);
}

const MASK = { maskSvg: maskSvgImages, rasterize: async (svg: string) => bytes(`drawn:${svg}`) };
const indexOf = (files: Map<string, string>) => JSON.parse(files.get("index.json") as string);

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
  assertNoSecret(files);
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
  assert.equal(files.get("Plain.1-2.png"), "PNG:Plain");
  const index = JSON.parse(files.get("index.json") as string);
  assert.deepEqual(index.meta.maskedFrames, ["1:1", "1:3"]);
  assert.deepEqual(index.assets, {});
});

test("負例: 描き直す png の大きさは、枠の width / height でなく外枠 (absoluteBoundingBox) × 倍率で、0.01 画素以上の端数は切り上げる", async () => {
  const { photo, withIcon, target } = setup();
  Object.assign(photo, { absoluteBoundingBox: { x: 0, y: 0, width: 307.611, height: 60 } });
  Object.assign(withIcon, { absoluteBoundingBox: { x: 0, y: 0, width: 100.0045, height: 50.0055 } });
  const drawn: number[][] = [];
  await dump(target, 2, "both", {
    maskSvg: maskSvgImages,
    rasterize: async (svg, width, height) => {
      drawn.push([width, height]);
      return bytes(`drawn:${svg}`);
    },
  });
  assert.deepEqual(drawn, [
    [616, 120],
    [200, 101],
  ]);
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
  assert.ok(
    index.meta.warnings.includes(
      "スクリーンショット失敗: Photo (1:1): 画像を塗りつぶした png を作れない (画像を含む Figma の png は使わない): 描けない"
    ),
    index.meta.warnings.join("\n")
  );
  assert.deepEqual(index.meta.maskedFrames, []);
  const entries = index.frames as { id: string; png?: string }[];
  assert.equal(entries.find((entry) => entry.id === "1:1")?.png, undefined, "書いていない png を index.json が指している");
  assert.equal(files.has("Plain.1-2.png"), true);
});

test("負例: ベクターの SVG を塗りつぶせなければ、元の SVG も出さずに警告に残す", async () => {
  const { icon, withIcon, target } = setup();
  const svg = `<svg><filter><feImage href="${DATA}"/></filter></svg>`;
  icon.exportAsync = async (settings: { format: string }) => (settings.format === "SVG_STRING" ? svg : bytes(svg));
  const files = filesOf(await dump({ ...target, roots: [withIcon] }, 2, "both", MASK));
  assertNoSecret(files);
  assert.equal(files.has("assets/svg/2-1.svg"), false);
  const warnings = indexOf(files).meta.warnings as string[];
  assert.ok(warnings.some((w) => w.startsWith("SVG の書き出しに失敗: icon (2:1): SVG の画像を塗りつぶせない")), warnings.join("\n"));
});

test("負例: 画像だけの書き出し (images: only) でも、画像の中身を入れない", async () => {
  const { target } = setup();
  const files = filesOf(await dump(target, 2, "only", MASK));
  assertNoSecret(files);
  assert.equal(files.has("Photo.1-1.png"), true);
  assert.deepEqual(indexOf(files).meta.maskedFrames, ["1:1", "1:3"]);
});

test("負例: スライスは範囲に重なるほかのレイヤーも描くので、画像を持たなくても描き直す", async () => {
  const { target } = setup();
  const slice = fakeFrame("4:1", "Slice", { type: "SLICE" }, `<svg><image width="3" height="3" href="${DATA}"/></svg>`);
  const files = filesOf(await dump({ ...target, roots: [slice] }, 2, "both", MASK));
  assertNoSecret(files);
  assert.deepEqual(slice.exported, ["SVG_STRING"]);
  assert.deepEqual(indexOf(files).meta.maskedFrames, ["4:1"]);
});

test("負例: 構造を読んだあとに足された画像も、png を書き出す時点で見て描き直す", async () => {
  const { target } = setup();
  const photo = fakeFrame("5:2", "photo", { type: "RECTANGLE", fills: [WHITE] });
  const icon = fakeFrame("5:3", "icon", { type: "VECTOR", fills: [WHITE] });
  const label = fakeFrame("5:4", "label", { type: "TEXT", characters: "x" });
  const screen = fakeFrame("5:1", "Screen", { children: [photo, icon, label] }, `<svg><image width="3" height="3" href="${DATA}"/></svg>`);
  // 先に読み終えた photo を、アイコンの SVG を書き出しているあいだに、ほかの人が画像に変える
  icon.exportAsync = async () => {
    photo.fills = [IMAGE];
    return "<svg/>";
  };
  const files = filesOf(await dump({ ...target, roots: [screen] }, 2, "both", MASK));
  assert.deepEqual(photo.fills, [IMAGE], "書き出しの途中で画像に変わっていない");
  assertNoSecret(files);
  assert.deepEqual(indexOf(files).meta.maskedFrames, ["5:1"]);
});

test("表示を切り替えるプロパティで隠した子の画像だけなら、描き直さずに Figma の png を使う", async () => {
  const { target } = setup();
  const hidden = fakeFrame("6:2", "photo", {
    type: "RECTANGLE",
    visible: false,
    fills: [IMAGE],
    componentPropertyReferences: { visible: "Photo#1:0" },
  });
  const screen = fakeFrame("6:1", "Screen", { children: [hidden] }, "<svg/>", false);
  const files = filesOf(await dump({ ...target, roots: [screen] }, 2, "both", MASK));
  assert.match(files.get("Screen.6-1.json") as string, /"id": "6:2"/);
  assert.deepEqual(screen.exported, ["PNG"]);
  assert.deepEqual(indexOf(files).meta.maskedFrames, []);
});

test("画像を渡す書き出し (既定) は変わらない: 元画像と Figma の png を出し、meta.maskedFrames は付かない", async () => {
  const { photo, target, imageReads } = setup();
  const files = filesOf(await dump(target, 2));
  assert.deepEqual(photo.exported, ["PNG"]);
  assert.equal(imageReads(), 1);
  assert.equal(files.get("assets/hash1.bin"), SECRET);
  assert.equal("maskedFrames" in JSON.parse(files.get("index.json") as string).meta, false);
});

// ---------------------------------------------------------------------------
// プラグインの本体 (code.ts) を通した確かめ
// ---------------------------------------------------------------------------

interface UiMessage extends Record<string, unknown> {
  type: string;
}

/** plugin の code.ts を動かし、画面 (ui.html) の代わりに受け答えする。storage は figma.clientStorage の中身 */
async function startLocalBridge(
  storage: Map<string, unknown>,
  getAsync = async (key: string) => storage.get(key),
  plugin = "local-bridge",
  figmaOverrides: Record<string, unknown> = {}
) {
  const { target } = setup();
  const figma = (globalThis as unknown as { figma: Record<string, unknown> }).figma;
  const posted: UiMessage[] = [];
  const ui: { onmessage?: (msg: unknown) => Promise<void> } & Record<string, unknown> = {
    postMessage: (msg: UiMessage) => {
      posted.push(msg);
      if (msg.type === "rasterize") void ui.onmessage?.({ type: "rasterized", id: msg.id, bytes: bytes(`drawn:${msg.svg}`) });
    },
  };
  Object.assign(figma, {
    fileKey: "fileKeyA",
    currentUser: { sessionId: 7 },
    showUI: () => {},
    ui,
    currentPage: { selection: target.roots, children: [], name: "Page" },
    clientStorage: {
      getAsync,
      setAsync: async (key: string, value: unknown) => void storage.set(key, value),
      deleteAsync: async (key: string) => void storage.delete(key),
      keysAsync: async () => [...storage.keys()],
    },
    ...figmaOverrides,
  });
  (globalThis as { __html__?: string }).__html__ = "";
  const built = buildSync({
    entryPoints: [path.join(root, `plugins/${plugin}/src/code.ts`)],
    bundle: true,
    format: "iife",
    write: false,
    target: "es2020",
    loader: { ".md": "text" },
  });
  new Function(built.outputFiles[0].text)();
  while (posted.length === 0) await new Promise((resolve) => setImmediate(resolve));
  const send = async (msg: unknown): Promise<UiMessage[]> => {
    posted.length = 0;
    await ui.onmessage?.(msg);
    return [...posted];
  };
  const started = [...posted];
  return { started, send };
}

/** imagesHidden は、依頼を渡すときの画面の印 */
const EXPORT = { type: "dev-request", request: { seq: 1, fileKey: "fileKeyA" }, imagesHidden: false };
const HIDDEN_KEY = "hideImages:fileKeyA";
const resultOf = (messages: UiMessage[]) =>
  filesOf(messages.find((m) => m.type === "dev-result") as unknown as { type: string; payload: { zip: Uint8Array } });

test("負例: 画像を渡さない設定のファイルでは、書き出しの依頼の結果に画像の中身が入らない。オフなら入る", async () => {
  const storage = new Map<string, unknown>([[HIDDEN_KEY, true]]);
  const { started, send } = await startLocalBridge(storage);
  assert.equal(started.find((m) => m.type === "dev-start")?.imagesHidden, true);
  const hidden = resultOf(await send(EXPORT));
  assertNoSecret(hidden);
  assert.deepEqual(indexOf(hidden).meta.maskedFrames, ["1:1", "1:3"]);

  await send({ type: "images-hidden-set", hidden: false });
  assert.equal(resultOf(await send(EXPORT)).get("assets/hash1.bin"), SECRET);
});

test("負例: 別の画面で変えられた設定を、書き出しと script の依頼のたびに画面へ伝える", async () => {
  const storage = new Map<string, unknown>([
    [HIDDEN_KEY, true],
    ["devRunToken:fileKeyA", "t"],
  ]);
  const { send } = await startLocalBridge(storage);
  storage.delete(HIDDEN_KEY);
  for (const request of [
    EXPORT,
    { type: "run-request", request: { seq: 2, fileKey: "fileKeyA", code: "return 1;", token: "t" }, imagesHidden: false },
  ]) {
    const sent = (await send(request)).filter((m) => m.type === "images-hidden-current");
    assert.deepEqual(sent, [{ type: "images-hidden-current", hidden: false }], request.type);
  }
});

test("負例: 画面の印がオンなら、保存した設定がまだオフでも画像を渡さない", { timeout: 5000 }, async () => {
  const cases: [string, (() => Promise<void>) | undefined][] = [
    ["オンの保存が終わらない", () => new Promise<void>(() => {})],
    ["オンの保存に失敗する", () => Promise.reject(new Error("storage down"))],
    ["別の画面がオフにした", undefined],
  ];
  for (const [label, setAsync] of cases) {
    for (const request of [
      { ...EXPORT, imagesHidden: true },
      {
        type: "run-request",
        request: { seq: 2, fileKey: "fileKeyA", code: "return typeof figma.exportAsync;", token: "t" },
        imagesHidden: true,
      },
    ]) {
      const { send } = await startLocalBridge(new Map<string, unknown>([["devRunToken:fileKeyA", "t"]]));
      if (setAsync !== undefined) {
        const { clientStorage } = (globalThis as unknown as { figma: { clientStorage: Record<string, unknown> } }).figma;
        clientStorage.setAsync = setAsync;
        void send({ type: "images-hidden-set", hidden: true });
      }
      const sent = await send(request);
      if (request.type === "dev-request") assertNoSecret(resultOf(sent));
      else assert.match(sent.find((m) => m.type === "run-result")?.body as string, /画像を渡さない設定なので/, label);
    }
  }
});

test("負例: 画像マスク固定の版は、画面の印や保存した設定がオフでも、切り替えを頼まれても、画像を渡さない", async () => {
  const storage = new Map<string, unknown>([
    [HIDDEN_KEY, false],
    ["devRunToken:fileKeyA", "t"],
  ]);
  const { started, send } = await startLocalBridge(storage, undefined, "local-bridge-masked");
  const start = started.find((m) => m.type === "dev-start");
  assert.deepEqual([start?.imagesHidden, start?.imagesLocked], [true, true]);
  assert.deepEqual(await send({ type: "images-hidden-set", hidden: false }), []);
  const hidden = resultOf(await send(EXPORT));
  assertNoSecret(hidden);
  assert.deepEqual(indexOf(hidden).meta.maskedFrames, ["1:1", "1:3"]);
  const script = { seq: 2, fileKey: "fileKeyA", code: "return typeof figma.exportAsync;", token: "t" };
  const sent = await send({ type: "run-request", request: script, imagesHidden: false });
  assert.match(sent.find((m) => m.type === "run-result")?.body as string, /画像を渡さない設定なので/);
  // ふつうの版は、外せないと画面に伝えない
  const normal = await startLocalBridge(new Map());
  assert.equal(normal.started.find((m) => m.type === "dev-start")?.imagesLocked, false);
});

test("負例: 始められないときの案内は、起動した版の manifest と名前だけを挙げる (固定の版から、画像を渡せる版へ誘導しない)", async () => {
  const manifestOf = (plugin: string) => `plugins/${plugin}/manifest.json`;
  for (const plugin of ["local-bridge", "local-bridge-masked"]) {
    const { name } = JSON.parse(readFileSync(path.join(root, manifestOf(plugin)), "utf8")) as { name: string };
    for (const missing of [{ fileKey: undefined }, { currentUser: null }]) {
      const { started } = await startLocalBridge(new Map(), undefined, plugin, missing);
      const message = started.find((m) => m.type === "error")?.message as string;
      assert.deepEqual(message.match(/plugins\/[a-z-]+\/manifest\.json/g), [manifestOf(plugin)], message);
      assert.ok(message.includes(`${name} を`), message);
    }
  }
});

test("負例: 画面のチェックは、画像マスク固定の版では押せず「外せない」と出す。ふつうの版では押せて、出さない。渡す文には、起動した版の名前が入る", async () => {
  const html = readFileSync(path.join(root, "plugins/local-bridge/src/ui.html"), "utf8");
  const script = /<script>([\s\S]*)<\/script>/.exec(html)?.[1] as string;
  for (const imagesLocked of [true, false]) {
    const elements = new Map<string, Record<string, unknown>>();
    const element = (id: string) => {
      if (!elements.has(id)) elements.set(id, { textContent: "" });
      return elements.get(id);
    };
    const context = createContext({
      document: { getElementById: element },
      parent: { postMessage: () => {} },
      crypto,
      AbortSignal,
      fetch: () => new Promise(() => {}),
      setInterval: () => 0,
    }) as { onmessage: (event: unknown) => void };
    runInContext(script, context);
    const plugin = imagesLocked ? "local-bridge-masked" : "local-bridge";
    const { name } = JSON.parse(readFileSync(path.join(root, `plugins/${plugin}/manifest.json`), "utf8")) as { name: string };
    const { started } = await startLocalBridge(new Map(), undefined, plugin);
    context.onmessage({ data: { pluginMessage: { ...started.find((m) => m.type === "dev-start"), imagesHidden: true } } });
    runInContext('devServer = "http://localhost:1";', context);
    assert.match(runInContext('runInstructions("t")', context) as string, new RegExp(`「${name.replace(/[()]/g, "\\$&")}」を頼む`));
    assert.equal(element("hide-images")?.checked, true);
    assert.equal(element("hide-images")?.disabled, imagesLocked);
    assert.equal(element("hide-images-locked")?.hidden, !imagesLocked);
  }
});

test("負例: 画像を渡さない設定を読めなければ、書き出さずに理由を返す", async () => {
  const storage = new Map<string, unknown>();
  let broken = false;
  const { send } = await startLocalBridge(storage, async (key) => {
    if (broken) throw new Error("storage down");
    return storage.get(key);
  });
  broken = true;
  assert.deepEqual(
    (await send(EXPORT)).filter((m) => m.type !== "progress"),
    [{ type: "dev-error", seq: 1, message: "画像を渡さない設定を読めないので書き出していない: Error: storage down" }]
  );
});

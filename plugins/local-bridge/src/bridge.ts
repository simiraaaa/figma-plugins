/**
 * Local Bridge の本体。プラグインの入口は、ふつうの版 (code.ts) と、画像マスク固定の版 (plugins/local-bridge-masked/src/code.ts) の 2 つ
 *
 * dev サーバー (npm run dev:server) につなぎ、AI が送った依頼をこのファイルで実行して結果を返す開発用プラグイン。
 * 依頼は 2 種類: Structure Dump と同じ書き出し (POST /export) と、Plugin API の script の実行 (POST /run)。
 * 書き出しは Structure Dump の dump() を build で取り込むので、Structure Dump から書き出したものと同じ出力になる。
 * 配らない (リリースの zip に入れない)。
 */

import {
  currentPageTarget,
  dump,
  DumpTarget,
  failureText,
  ImageMask,
} from "../../structure-dump/src/dump";
import { DEFAULT_SCREENSHOT_SCALE, ImagesMode, parseImagesMode } from "../../structure-dump/src/plan";
import { maskSvgImages } from "./mask";
import {
  changeImagesHidden,
  ensureRunToken,
  exportRefusal,
  imagesHidden,
  renewRunTokens,
  runScript,
  sessionIdOf,
} from "./run";

interface DevRequest {
  seq: number;
  /** 行き先のファイル。このファイルの figma.fileKey と違えば処理しない */
  fileKey?: string;
  nodeIds?: string[];
  scale?: number;
  /** 省略は both。dev サーバーが 3 値以外を断るが、届いたら書き出さずに dev-error で返す */
  images?: ImagesMode;
}

/** 依頼の id を書き出し対象にする。PAGE の id を 1 つだけ渡したら、そのページ直下を書き出す */
async function devTarget(nodeIds: readonly string[] | undefined): Promise<DumpTarget> {
  if (nodeIds === undefined) return currentPageTarget();
  const nodes: SceneNode[] = [];
  for (const id of nodeIds) {
    const node = await figma.getNodeByIdAsync(id);
    if (node === null) throw new Error(`ノードが見つからない: ${id}`);
    if (node.type === "PAGE") {
      if (nodeIds.length !== 1) throw new Error(`ページの id は単独で指定する: ${id}`);
      await node.loadAsync();
      return { roots: node.children, source: "page", scope: `page:${node.name}` };
    }
    if (node.type === "DOCUMENT") throw new Error(`ドキュメントは指定できない: ${id}`);
    nodes.push(node);
  }
  return { roots: nodes, source: "nodes", scope: "nodes" };
}

interface DevRunRequest {
  seq: number;
  fileKey?: string;
  code: string;
  token: string;
}

type DevMessage =
  /** imagesHidden は、依頼を渡したときの画面の「AI に画像を渡さない」の印 */
  | { type: "dev-request"; request: DevRequest; imagesHidden: boolean }
  | { type: "run-request"; request: DevRunRequest; imagesHidden: boolean }
  /** このファイルの合言葉を読む (無ければ candidate で作る)。renew なら全ファイルの合言葉を消して作り直す */
  | { type: "token-get" | "token-renew"; id: number; candidate: string }
  /** 人が「AI に画像を渡さない」を切り替えた */
  | { type: "images-hidden-set"; hidden: boolean }
  /** rasterize の返事。描けなければ error */
  | { type: "rasterized"; id: number; bytes?: Uint8Array; error?: string }
  | { type: "ui-compact"; compact: boolean };

const rasterizeWaits = new Map<number, (msg: { bytes?: Uint8Array; error?: string }) => void>();
let nextRasterize = 1;

/** SVG を png にする canvas は UI の iframe にしか無いので、UI に描かせる */
function rasterize(svg: string, width: number, height: number): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const id = nextRasterize;
    nextRasterize += 1;
    rasterizeWaits.set(id, ({ bytes, error }) => {
      if (bytes === undefined) reject(new Error(error));
      else resolve(bytes);
    });
    figma.ui.postMessage({ type: "rasterize", id, svg, width, height });
  });
}

const IMAGE_MASK: ImageMask = { maskSvg: maskSvgImages, rasterize };

/**
 * 画面の印 (shown) か保存した設定の、どちらかがオンなら画像を渡さない。
 * 保存の途中・保存の失敗・同じファイルの別の画面での切り替えで 2 つはずれるので、片方だけを見ると、オンに見えているのに渡してしまう。
 * 保存した設定は依頼ごとに読み、画面の印もそれに合わせる。
 * 画像マスク固定の版 (imagesLocked) は、どちらも見ずに渡さない
 */
async function hidesImages(fileKey: string, shown: boolean, imagesLocked: boolean): Promise<boolean> {
  if (imagesLocked) return true;
  const stored = await imagesHidden(figma.clientStorage, fileKey);
  figma.ui.postMessage({ type: "images-hidden-current", hidden: stored });
  return shown || stored;
}

/** 起動した版の、メニューに出る名前と manifest。固定の版の人を、画像を渡せるふつうの版へ案内しないために分ける */
function selfOf(imagesLocked: boolean): { name: string; manifest: string } {
  return imagesLocked
    ? { name: "Local Bridge (画像マスク固定)", manifest: "plugins/local-bridge-masked/manifest.json" }
    : { name: "Local Bridge", manifest: "plugins/local-bridge/manifest.json" };
}

/** 小さくしたかは残さず、開くたびに広げた大きさで始める */
const UI_SIZE = { width: 480, height: 600 };
const UI_COMPACT_SIZE = { width: 200, height: 32 };

/**
 * UI が dev サーバーから依頼を long-poll で取り、ここへ 1 件ずつ渡す。
 * 結果は UI がサーバーへ POST する (ネットワークに出られるのは UI の iframe だけ)
 */
async function runLocalBridge(imagesLocked: boolean): Promise<void> {
  figma.showUI(__html__, UI_SIZE);
  const self = selfOf(imagesLocked);
  // dev サーバーは依頼をファイル (fileKey) ごとに振り分けるので、自分のファイルを名乗れなければつながない。
  // 開発用プラグインの figma.fileKey は、manifest の enablePrivatePluginApi が無いと取れない
  const fileKey = figma.fileKey;
  if (typeof fileKey !== "string" || fileKey === "") {
    figma.ui.postMessage({
      type: "error",
      message:
        "このファイルの fileKey が取れないので、dev サーバーにつながない。\n" +
        `Figma で プラグイン → 開発 → マニフェストからプラグインをインポート… から ${self.manifest} を取り込み直し、${self.name} を開き直す`,
    });
    return;
  }
  // dev サーバーは、同じファイルを別の画面で開いた 2 つ目の Local Bridge を画面の sessionId で見分けて断るので、名乗れなければつながない
  const session = sessionIdOf(figma);
  if (session === undefined) {
    figma.ui.postMessage({
      type: "error",
      message:
        "この画面の sessionId が取れないので、dev サーバーにつながない。\n" +
        `${self.name} を閉じて開き直す (manifest の currentuser の権限は、ホットリロードでは効かない)。` +
        `それでも出るなら、Figma で プラグイン → 開発 → マニフェストからプラグインをインポート… から ${self.manifest} を取り込み直す`,
    });
    return;
  }
  // 合言葉はファイルごとに clientStorage に残す (ホットリロードや開き直しでも同じ値が効く)。
  // 乱数は UI が作る (crypto.getRandomValues は UI の iframe で使う)
  figma.ui.onmessage = async (msg: DevMessage) => {
    if (msg.type === "ui-compact") {
      const size = msg.compact ? UI_COMPACT_SIZE : UI_SIZE;
      figma.ui.resize(size.width, size.height);
      return;
    }
    if (msg.type === "rasterized") {
      const settle = rasterizeWaits.get(msg.id);
      rasterizeWaits.delete(msg.id);
      settle?.(msg);
      return;
    }
    if (msg.type === "images-hidden-set") {
      if (imagesLocked) return;
      const changed = await changeImagesHidden(figma.clientStorage, fileKey, msg.hidden);
      figma.ui.postMessage({ type: "images-hidden", hidden: changed.hidden, error: changed.error });
      return;
    }
    if (msg.type === "token-get" || msg.type === "token-renew") {
      const token =
        msg.type === "token-renew"
          ? await renewRunTokens(figma.clientStorage, fileKey, msg.candidate)
          : await ensureRunToken(figma.clientStorage, fileKey, msg.candidate);
      figma.ui.postMessage({ type: "token", id: msg.id, token });
      return;
    }
    if (msg.type === "run-request") {
      const { seq, code, token } = msg.request;
      const body = await runScript({
        code,
        token,
        fileKey: msg.request.fileKey,
        ownFileKey: fileKey,
        store: figma.clientStorage,
        hidesImages: () => hidesImages(fileKey, msg.imagesHidden, imagesLocked),
        api: figma,
      });
      figma.ui.postMessage({ type: "run-result", seq, body });
      return;
    }
    if (msg.type !== "dev-request") return;
    const request = msg.request;
    const wrongFile = exportRefusal(request, fileKey);
    if (wrongFile !== undefined) {
      figma.ui.postMessage({ type: "dev-error", seq: request.seq, message: wrongFile });
      return;
    }
    const images = parseImagesMode(request.images);
    if (images === null) {
      figma.ui.postMessage({
        type: "dev-error",
        seq: request.seq,
        message: `images は "both"・"none"・"only" のどれかにする (届いた値: ${JSON.stringify(request.images)})`,
      });
      return;
    }
    let hidden: boolean;
    try {
      hidden = await hidesImages(fileKey, msg.imagesHidden, imagesLocked);
    } catch (err) {
      const message = `画像を渡さない設定を読めないので書き出していない: ${failureText(err)}`;
      figma.ui.postMessage({ type: "dev-error", seq: request.seq, message });
      return;
    }
    try {
      const outcome = await dump(
        await devTarget(request.nodeIds),
        request.scale ?? DEFAULT_SCREENSHOT_SCALE,
        images,
        hidden ? IMAGE_MASK : undefined
      );
      if (outcome.type === "empty") {
        figma.ui.postMessage({ type: "dev-error", seq: request.seq, message: outcome.message });
      } else {
        figma.ui.postMessage({ type: "dev-result", seq: request.seq, payload: outcome.payload });
      }
    } catch (err) {
      figma.ui.postMessage({ type: "dev-error", seq: request.seq, message: failureText(err) });
    }
  };
  figma.ui.postMessage({
    type: "dev-start",
    fileKey,
    fileName: figma.root.name,
    session,
    imagesHidden: imagesLocked || (await imagesHidden(figma.clientStorage, fileKey)),
    imagesLocked,
    pluginName: self.name,
  });
}

/** imagesLocked なら、人も外せない形で「AI に画像を渡さない」をオンに固定する */
export function startLocalBridge({ imagesLocked }: { imagesLocked: boolean }): void {
  runLocalBridge(imagesLocked).catch((err: unknown) => {
    figma.ui.postMessage({ type: "error", message: `${failureText(err)}\nLocal Bridge を始められませんでした` });
  });
}

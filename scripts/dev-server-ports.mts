/**
 * dev サーバーの待ち受け。候補のポートから空いているものを選び、もう動いている dev サーバーがあれば相乗りする。
 */
import http from "node:http";
import { DEV_SERVER_APP, DEV_SERVER_PROTOCOL } from "./dev-server-lib.mts";

async function getJson(url: string): Promise<Record<string, unknown> | undefined> {
  try {
    const body = (await (await fetch(url, { signal: AbortSignal.timeout(2000) })).json()) as unknown;
    return typeof body === "object" && body !== null ? (body as Record<string, unknown>) : undefined;
  } catch {
    // JSON を返さない・2 秒以内に答えない
    return undefined;
  }
}

/** 使用中のポートの相手が dev サーバーとして GET /status に答えれば、その置き場所と、いまのプラグインがつながる版か */
async function runningDevServer(base: string): Promise<{ outDir?: string; current: boolean } | undefined> {
  const status = await getJson(`${base}/status`);
  if (typeof status?.version !== "number") return undefined;
  // GET /hello が無い版には、候補のポートを探す新しいプラグインがつながらない
  const hello = await getJson(`${base}/hello`);
  return {
    outDir: typeof status.outDir === "string" ? status.outDir : undefined,
    current: hello?.app === DEV_SERVER_APP && hello.protocol === DEV_SERVER_PROTOCOL,
  };
}

export type CandidateOutcome =
  /** busy は、先に試して dev サーバーでない相手が使っていたポート */
  | { kind: "listening"; port: number; servers: http.Server[]; errors: string[]; busy: number[] }
  /**
   * 候補のポートで dev サーバーがもう動いている。outDir は古い版では無い。
   * current が false なら、いまのプラグインがつながらないか、依頼を実行しない古い版
   */
  | { kind: "running"; port: number; outDir?: string; current: boolean }
  /** 候補のポートがどれも、dev サーバーでない相手に使われている */
  | { kind: "busy"; ports: number[] };

/**
 * 候補のポートを前から順に試し、空いている最初のポートの hosts で待ち受ける。
 * どれかの候補で dev サーバーが動いていれば、新しく起動せずに相乗りする (プラグインは 1 つの dev サーバーにしかつながらない)
 */
export async function listenOnCandidatePorts(
  handler: http.RequestListener,
  ports: readonly number[],
  hosts: readonly string[]
): Promise<CandidateOutcome> {
  // 前の候補が空いていても、後ろの候補で動いている dev サーバーがある
  // (前の候補を使っていた別のアプリが、その dev サーバーの起動後にポートを手放した)
  for (const port of ports) {
    const running = await runningDevServer(`http://${urlHost(hosts[0])}:${port}`);
    if (running !== undefined) return { kind: "running", port, ...running };
  }
  const busy: number[] = [];
  for (const port of ports) {
    const outcome = await listenOnHosts(handler, port, hosts);
    if (outcome.inUse === undefined) {
      return { kind: "listening", port, servers: outcome.servers, errors: outcome.errors, busy };
    }
    // localhost に聞くと、もう片方のアドレスで別のものに届きうるので、使用中だったアドレスに聞く
    const running = await runningDevServer(`http://${outcome.inUse}:${port}`);
    if (running !== undefined) return { kind: "running", port, ...running };
    busy.push(port);
  }
  return { kind: "busy", ports: busy };
}

/** 候補のポートで起動しなかったとき、次にどうするかを返す */
export function notStartedMessage(outcome: Exclude<CandidateOutcome, { kind: "listening" }>): string {
  if (outcome.kind === "running") {
    const where = outcome.outDir === undefined ? "" : `結果の置き場所は ${outcome.outDir}。`;
    if (!outcome.current) {
      return (
        `古い版の dev サーバーが http://localhost:${outcome.port} で動いている。${where}` +
        "いまのプラグインはこの版につながらないか、この版の依頼を実行しないので、止めてから npm run dev:server で起動し直す。" +
        "止めると、それを使っているほかのセッションの依頼も止まるので、止める前に人に確かめる"
      );
    }
    return (
      `dev サーバーはもう http://localhost:${outcome.port} で動いている。${where}新しく起動せず、動いているほうにそのまま依頼する。` +
      "止めると、それを使っているほかのセッションの依頼も止まる"
    );
  }
  return (
    `候補のポート ${outcome.ports.join("・")} がどれも、dev サーバーとして答えない相手 (別のアプリか、答えられなくなった dev サーバー) に使われている。` +
    "どれかを空けるか、候補を変える " +
    "(scripts/dev-server-lib.mts の DEV_PORTS・plugins/local-bridge/manifest.json と plugins/local-bridge-masked/manifest.json の devAllowedDomains・plugins/local-bridge/src/ui.html の DEV_PORTS をそろえて変え、npm run build:local-bridge を実行して Local Bridge を起動し直す)"
  );
}

export interface ListenOutcome {
  /** 待ち受けているサーバー。使用中のアドレスがあったときは空 (待ち受けた分も閉じる) */
  servers: http.Server[];
  /** 使用中だったアドレス (URL に書く形。IPv6 は [] で囲む) */
  inUse?: string;
  /** 使用中以外の理由で待ち受けられなかったアドレスと理由 */
  errors: string[];
}

/** 待ち受けるアドレスを URL に書く形にする (IPv6 は [] で囲む) */
function urlHost(host: string): string {
  return host.includes(":") ? `[${host}]` : host;
}

/**
 * hosts のそれぞれで port を待ち受ける。どれかが使用中なら、待ち受けた分も閉じる
 * (片方だけで依頼を受け始めると、起動できなかったプロセスが依頼を受けてしまう)
 */
export function listenOnHosts(
  handler: http.RequestListener,
  port: number,
  hosts: readonly string[]
): Promise<ListenOutcome> {
  return new Promise((resolve) => {
    const listening: http.Server[] = [];
    const errors: string[] = [];
    let inUse: string | undefined;
    let settled = 0;
    const settle = (): void => {
      settled += 1;
      if (settled < hosts.length) return;
      if (inUse === undefined) {
        resolve({ servers: listening, errors });
        return;
      }
      listening.forEach((server) => server.close());
      resolve({ servers: [], inUse, errors });
    };
    for (const host of hosts) {
      const server = http.createServer(handler);
      server.once("error", (e: NodeJS.ErrnoException) => {
        if (e.code === "EADDRINUSE") inUse ??= urlHost(host);
        else errors.push(`${host}: ${e.message}`);
        settle();
      });
      server.listen(port, host, () => {
        listening.push(server);
        settle();
      });
    }
  });
}

import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

const LINK_RELS = /<link rel="(icon|apple-touch-icon|manifest)"/g;

/**
 * A streamed Suspense segment that carries icon or manifest links: Next 15.5 streams a page's metadata this way for
 * browsers (the hidden div with the title, metas and links, then the script that moves it into place). Matched as whole
 * elements, so the page around it stays well-formed HTML when it is taken out.
 */
const STREAMED_METADATA = /<div hidden id="S:(\d+)">(?:(?!<\/div>)[\s\S])*?<link rel="(?:icon|apple-touch-icon|manifest)"(?:(?!<\/div>)[\s\S])*?<\/div><script>(?:(?!<\/script>)[\s\S])*?\$RC\("B:\d+","S:\1"\)(?:(?!<\/script>)[\s\S])*?<\/script>/;

/** What the proxy did with one HTML page: the links its head carried, and the metadata segment it held back, if any. */
export type Held = { path: string; headRels: string[]; segment: string | null };

/**
 * A proxy to `origin` that holds back each HTML page's streamed metadata segment (STREAMED_METADATA) until release(),
 * sending the rest of the page at once and that segment last, so it arrives after React has rendered the page. A page
 * whose metadata is in its head has no such segment, and passes through whole. `held` says which it was, for each page.
 */
export async function holdingMetadata(origin: string) {
  let release = () => {};
  const released = new Promise<void>((r) => (release = r));
  const held: Held[] = [];
  const server = createServer(async (req, res) => {
    const upstream = await fetch(origin + req.url, { headers: { "user-agent": req.headers["user-agent"] ?? "", accept: req.headers.accept ?? "*/*" }, redirect: "manual" });
    const headers: Record<string, string> = {};
    upstream.headers.forEach((value, key) => void (["content-encoding", "content-length", "transfer-encoding"].includes(key) || (headers[key] = value)));
    res.writeHead(upstream.status, headers);
    const body = Buffer.from(await upstream.arrayBuffer());
    if (!headers["content-type"]?.includes("text/html")) return res.end(body);
    const html = body.toString();
    const head = html.slice(0, Math.max(0, html.indexOf("</head>")));
    const segment = STREAMED_METADATA.exec(html);
    const t = html.indexOf("<title");
    console.log("PROBE", req.url, "len", html.length, "title at", t, "body at", html.indexOf("<body"), "\n", JSON.stringify(html.slice(Math.max(0, t - 600), t + 1500)));
    const close = html.lastIndexOf("</body>");
    held.push({ path: req.url ?? "", headRels: [...head.matchAll(LINK_RELS)].map((m) => m[1]!).sort(), segment: segment && close > segment.index ? segment[0] : null });
    if (!segment || close < segment.index) return res.end(html);
    res.write(html.slice(0, segment.index) + html.slice(segment.index + segment[0].length, close));
    await released;
    res.end(segment[0] + html.slice(close));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    held,
    release,
    close: () => new Promise((r) => (server.closeAllConnections(), server.close(r))),
  };
}

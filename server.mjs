// 简历站服务端：持有解密密钥和查看密码，密码正确才返回明文。
// 只显式处理 /、/assets/*.png、/api/meta、/api/unlock 几条路由，没有任何按路径读文件的代码，
// secrets.json、server.mjs、resume.enc.json 本身不会被 HTTP 暴露。
import { createDecipheriv, createHash, timingSafeEqual } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";

const FAILS_PER_MINUTE = 5;
const WINDOW_MS = 60_000;
const MAX_BODY_BYTES = 1024;

export function decrypt({ iv, tag, ciphertext }, keyHex) {
  const decipher = createDecipheriv("aes-256-gcm", Buffer.from(keyHex, "hex"), Buffer.from(iv, "base64"));
  decipher.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(ciphertext, "base64")), decipher.final()]).toString("utf8");
}

export function verifyPassword(input, expected) {
  const sha256 = (text) => createHash("sha256").update(text).digest();
  return timingSafeEqual(sha256(input), sha256(expected));
}

function send(res, status, body, type = "application/json; charset=utf-8") {
  res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store" });
  res.end(body);
}

export function createApp({ plain, meta, password, indexHtml, assets = new Map() }) {
  // 全局限流：所有访客共享每分钟 FAILS_PER_MINUTE 次失败额度。
  // 不按来源 IP：ZCode Sites 网关不覆盖 X-Forwarded-For，客户端伪造它就能绕过按 IP 的限流。
  // 代价：有人故意输错会让所有人一分钟内无法解锁；多实例时各实例独立计数。
  const fails = [];
  const blocked = () => {
    const now = Date.now();
    while (fails.length && now - fails[0] >= WINDOW_MS) fails.shift();
    return fails.length >= FAILS_PER_MINUTE;
  };

  function unlock(req, res) {
    if (!/^application\/json\b/.test(req.headers["content-type"] ?? "")) {
      return send(res, 415, '{"error":"unsupported_media_type"}');
    }
    if (blocked()) return send(res, 429, '{"error":"too_many_attempts"}');

    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) return req.destroy();
      chunks.push(chunk);
    });
    req.on("end", () => {
      let input;
      try {
        input = JSON.parse(Buffer.concat(chunks).toString("utf8")).password;
      } catch {
        // 不是合法 JSON，按密码错误处理
      }
      if (typeof input !== "string" || !verifyPassword(input, password)) {
        fails.push(Date.now());
        return send(res, 401, '{"error":"wrong_password"}');
      }
      send(res, 200, plain);
    });
  }

  return createServer((req, res) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    let pathname;
    try {
      pathname = new URL(req.url ?? "/", "http://localhost").pathname;
    } catch {
      return send(res, 400, '{"error":"bad_request"}');
    }
    if (req.method === "GET" && pathname === "/") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" });
      return res.end(indexHtml);
    }
    // /assets/<文件名>：只提供启动时读进内存的图片，按精确文件名查表，不拼接路径
    const asset = pathname.startsWith("/assets/") ? assets.get(pathname.slice("/assets/".length)) : undefined;
    if (req.method === "GET" && asset) {
      res.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "public, max-age=86400" });
      return res.end(asset);
    }
    if (req.method === "GET" && pathname === "/api/meta") return send(res, 200, JSON.stringify(meta));
    if (req.method === "POST" && pathname === "/api/unlock") return unlock(req, res);
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }).end("Not Found");
  });
}

async function main() {
  const root = (name) => new URL(`./${name}`, import.meta.url);
  const assetDir = root("public/assets/");
  const [{ DATA_ENCRYPTION_KEY, RESUME_PASSWORD }, enc, indexHtml, names] = await Promise.all([
    readFile(root("secrets.json"), "utf8").then(JSON.parse),
    readFile(root("resume.enc.json"), "utf8").then(JSON.parse),
    readFile(root("public/index.html"), "utf8"),
    readdir(assetDir),
  ]);
  if (!DATA_ENCRYPTION_KEY || !RESUME_PASSWORD) throw new Error("secrets.json 缺少 DATA_ENCRYPTION_KEY 或 RESUME_PASSWORD");
  const plain = decrypt(enc, DATA_ENCRYPTION_KEY); // 密钥与密文不匹配时启动即失败
  const assets = new Map(await Promise.all(names.filter((name) => name.endsWith(".png")).map(async (name) => [name, await readFile(new URL(name, assetDir))])));
  const port = Number(process.env.PORT ?? 3000);
  createApp({ plain, meta: enc.meta, password: RESUME_PASSWORD, indexHtml, assets }).listen(port, "0.0.0.0", () => {
    console.log(`resume server listening on 0.0.0.0:${port}`);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}

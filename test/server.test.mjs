import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { request } from "node:http";
import { test } from "node:test";
import { encrypt, toMeta } from "../scripts/encrypt.mjs";
import { createApp, decrypt, verifyPassword } from "../server.mjs";

// 全部用临时随机值和假数据，不读 .env。
const key = randomBytes(32).toString("hex");
const password = randomBytes(9).toString("base64url");
const resume = { sections: [{ title: "测试模块", items: [{ heading: "甲", sub: "", fields: [], bullets: ["乙"] }] }] };
const plain = JSON.stringify(resume);
const indexHtml = "<!doctype html><html>ok</html>";

async function start(assets) {
  const server = createApp({ plain, meta: toMeta(resume), password, indexHtml, assets });
  server.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  return server;
}

const base = (server) => `http://127.0.0.1:${server.address().port}`;

async function unlock(server, body, headers = {}) {
  return fetch(`http://127.0.0.1:${server.address().port}/api/unlock`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body,
  });
}

const ok = (body) => JSON.stringify({ password: body });

// 用 http 模块原样发送请求行，路径不经客户端规范化；返回状态码，连接被断开时返回 undefined。
function rawStatus(server, path) {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port: server.address().port, path });
    req.on("response", (res) => resolve(res.statusCode));
    req.on("error", reject);
    req.end();
  });
}

test("加密后能用同一密钥还原，换密钥解不开", () => {
  const enc = encrypt(plain, key);
  assert.equal(decrypt(enc, key), plain);
  assert.throws(() => decrypt(enc, randomBytes(32).toString("hex")));
  assert.throws(() => encrypt(plain, "not-hex"));
});

test("密码比对：正确通过，错误拒绝", () => {
  assert.equal(verifyPassword(password, password), true);
  assert.equal(verifyPassword(`${password}x`, password), false);
  assert.equal(verifyPassword("", password), false);
});

test("GET / 返回页面，GET /api/meta 只含标题和数量", async (t) => {
  const server = await start();
  t.after(() => server.close());
  const home = await fetch(base(server));
  assert.equal(home.status, 200);
  assert.match(home.headers.get("content-type"), /text\/html/);
  assert.equal(await home.text(), indexHtml);

  const meta = await fetch(`${base(server)}/api/meta`);
  assert.equal(meta.status, 200);
  assert.equal(meta.headers.get("cache-control"), "no-store");
  assert.deepEqual(await meta.json(), { sections: [{ title: "测试模块", count: 1 }] });
});

test("正确密码返回明文，错误密码 401 且不泄露明文", async (t) => {
  const server = await start();
  t.after(() => server.close());
  const good = await unlock(server, ok(password));
  assert.equal(good.status, 200);
  assert.equal(good.headers.get("cache-control"), "no-store");
  assert.equal(await good.text(), plain);

  const bad = await unlock(server, ok("wrong"));
  assert.equal(bad.status, 401);
  assert.equal(await bad.text(), '{"error":"wrong_password"}');
});

test("非 JSON 请求 415；超大或畸形请求被拒绝", async (t) => {
  const server = await start();
  t.after(() => server.close());
  assert.equal((await unlock(server, ok(password), { "Content-Type": "text/plain" })).status, 415);
  await assert.rejects(unlock(server, ok("x".repeat(2000))));
  assert.equal(await rawStatus(server, "http://["), 400);
});

test("连续失败 5 次后被限流，伪造 X-Forwarded-For 也绕不过", async (t) => {
  const server = await start();
  t.after(() => server.close());
  for (let i = 1; i <= 5; i++) {
    assert.equal((await unlock(server, ok("wrong"), { "X-Forwarded-For": `203.0.113.${i}` })).status, 401);
  }
  assert.equal((await unlock(server, ok(password), { "X-Forwarded-For": "203.0.113.250" })).status, 429);
});

test("密钥、源码、密文等任何非白名单路径都是 404", async (t) => {
  const server = await start();
  t.after(() => server.close());
  for (const path of [
    "/secrets.json",
    "/server.mjs",
    "/resume.enc.json",
    "/start.sh",
    "/public/index.html",
    "/.env",
    "/api/unlock",
    "/%2e%2e/secrets.json",
  ]) {
    const res = await fetch(`${base(server)}${path}`);
    assert.equal(res.status, 404, path);
    assert.equal(await res.text(), "Not Found");
  }
  assert.equal(await rawStatus(server, "/../secrets.json"), 404);
});

test("/assets/ 只提供启动时读入的图片，按精确文件名查表，其他一律 404", async (t) => {
  const png = Buffer.from("89504e470d0a1a0a", "hex");
  const server = await start(new Map([["star.png", png]]));
  t.after(() => server.close());
  const res = await fetch(`${base(server)}/assets/star.png`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "image/png");
  assert.equal(res.headers.get("cache-control"), "public, max-age=86400");
  assert.deepEqual(Buffer.from(await res.arrayBuffer()), png);
  for (const path of ["/assets/missing.png", "/assets/", "/assets/star.png/", "/assets/..%2Fsecrets.json", "/assets/%2e%2e/secrets.json"]) {
    assert.equal(await rawStatus(server, path), 404, path);
  }
  assert.equal(await rawStatus(server, "/assets/../secrets.json"), 404);
  assert.equal((await fetch(`${base(server)}/assets/star.png`, { method: "POST" })).status, 404);
});

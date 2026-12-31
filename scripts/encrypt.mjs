// 把明文 resume.json 加密成 resume.enc.json，仓库里只提交密文。
// 替换真实数据：改 resume.json → npm run encrypt → 提交 resume.enc.json。
// 改了 .env 里的 DATA_ENCRYPTION_KEY 也必须重新运行本脚本，否则线上解不开。
import { createCipheriv, randomBytes } from "node:crypto";
import { realpathSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

export function encrypt(plain, keyHex) {
  const key = Buffer.from(keyHex, "hex");
  if (key.length !== 32) throw new Error("DATA_ENCRYPTION_KEY 必须是 64 位十六进制（32 字节）");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return {
    v: 1,
    cipher: "aes-256-gcm",
    iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    ciphertext: ciphertext.toString("base64"),
  };
}

// 公开骨架：只暴露模块标题和条目数量，用于未解锁时的马赛克占位。
export function toMeta(resume) {
  return { sections: resume.sections.map((s) => ({ title: s.title, count: s.items.length })) };
}

async function main() {
  process.loadEnvFile();
  const { DATA_ENCRYPTION_KEY } = process.env;
  if (!DATA_ENCRYPTION_KEY) throw new Error("请在 .env 中设置 DATA_ENCRYPTION_KEY");
  const resume = JSON.parse(await readFile("resume.json", "utf8"));
  await writeFile("resume.enc.json", `${JSON.stringify({ ...encrypt(JSON.stringify(resume), DATA_ENCRYPTION_KEY), meta: toMeta(resume) }, null, 2)}\n`);
  console.log("resume.enc.json 已更新");
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}

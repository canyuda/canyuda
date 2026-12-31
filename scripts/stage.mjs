// 重建部署包 .zcode-site/stage/，只放运行需要的文件。
// ZCode Sites 不注入环境变量、deploy 也拒绝 .env，所以密钥和密码由 .env 生成 secrets.json 随包上传。
import { copyFile, cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";

const STAGE = ".zcode-site/stage";
const FILES = ["server.mjs", "resume.enc.json", "public/index.html"];

process.loadEnvFile();
const { DATA_ENCRYPTION_KEY, RESUME_PASSWORD } = process.env;
if (!DATA_ENCRYPTION_KEY || !RESUME_PASSWORD) throw new Error("请在 .env 中设置 DATA_ENCRYPTION_KEY 和 RESUME_PASSWORD");

await rm(STAGE, { recursive: true, force: true });
await mkdir(`${STAGE}/public`, { recursive: true });
for (const file of FILES) await copyFile(file, `${STAGE}/${file}`);
await cp("public/assets", `${STAGE}/public/assets`, { recursive: true });
// 云端用 bash 执行，CRLF 会让它直接失败
await writeFile(`${STAGE}/start.sh`, (await readFile("deploy/start.sh", "utf8")).replace(/\r\n/g, "\n"));
await writeFile(`${STAGE}/secrets.json`, JSON.stringify({ DATA_ENCRYPTION_KEY, RESUME_PASSWORD }));
console.log(`stage 已重建：${FILES.join("、")}、public/assets/、start.sh、secrets.json`);

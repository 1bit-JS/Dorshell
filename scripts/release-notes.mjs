// 릴리스 워크플로가 쓴다. 태그가 package.json·Cargo.toml 버전과 같은지 확인하고,
// CHANGELOG.md에서 그 버전 부분을 꺼내 `release-notes.md`로 쓴다. 없으면 실패한다.
// 사용: node scripts/release-notes.mjs v0.6.0
import { readFileSync, writeFileSync } from "node:fs";

const tag = process.argv[2] ?? "";
const fail = (message) => {
  console.error(message);
  process.exit(1);
};

const version = JSON.parse(readFileSync("package.json", "utf8")).version;
const cargo = /^version\s*=\s*"([^"]+)"/m.exec(readFileSync("src-tauri/Cargo.toml", "utf8"))?.[1];
if (tag !== `v${version}`) fail(`tag ${tag} does not match package.json version ${version}`);
if (cargo !== version) fail(`Cargo.toml version ${cargo} does not match package.json version ${version}`);

const changelog = readFileSync("CHANGELOG.md", "utf8").replace(/\r\n/g, "\n");
const start = changelog.indexOf(`\n## ${tag}\n`);
if (start < 0) fail(`CHANGELOG.md has no "## ${tag}" section`);
const body = changelog.slice(start + `\n## ${tag}\n`.length);
const end = body.search(/\n## /);
const notes = (end < 0 ? body : body.slice(0, end)).trim();
if (!notes) fail(`CHANGELOG.md section for ${tag} is empty`);
writeFileSync("release-notes.md", `${notes}\n`);
console.log(notes);

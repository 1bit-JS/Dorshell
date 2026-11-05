// 번역이 코드와 맞는지 확인한다: 코드에서 쓰는 문구가 모두 en.json에 있고, 안 쓰는 번역이 없고,
// `{{값}}`과 `<b>`·`<c>` 표시가 양쪽에서 같고, tr 없이 화면에 나갈 수 있는 한글 문자열이 없어야 한다.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import ts from "typescript";

const HANGUL = /[가-힣]/;
const en = JSON.parse(readFileSync("src/locales/en.json", "utf8"));
const used = new Set();
const errors = [];
const tracked = (...globs) => execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", ...globs]).toString().trim().split("\n").filter(Boolean);

for (const file of tracked("src/*.ts", "src/*.tsx")) {
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const where = (n) => `${file}:${source.getLineAndCharacterOfPosition(n.getStart(source)).line + 1}`;
  const visit = (n) => {
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && ["tr", "trRich"].includes(n.expression.text)) {
      const [key, ...rest] = n.arguments;
      if (key && ts.isStringLiteralLike(key)) used.add(key.text);
      else errors.push(`${where(n)}: 문구는 문자열 그대로 넘겨야 합니다`);
      rest.forEach(visit);
      return;
    }
    if (ts.isStringLiteralLike(n) && HANGUL.test(n.text)) errors.push(`${where(n)}: tr 없는 문구: ${n.text}`);
    if (ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n)) {
      if (HANGUL.test(n.text)) errors.push(`${where(n)}: tr 없는 문구: ${n.text}`);
    }
    if (ts.isJsxText(n) && HANGUL.test(n.text)) errors.push(`${where(n)}: tr 없는 문구: ${n.text.trim()}`);
    ts.forEachChild(n, visit);
  };
  visit(source);
}

// 러스트는 `tr!("문구", ...)`만 찾는다. 테스트 안의 한글은 화면에 나가지 않는다.
for (const file of tracked("src-tauri/src/*.rs")) {
  const text = readFileSync(file, "utf8");
  for (const m of text.matchAll(/\btr!\(\s*"((?:[^"\\]|\\.)*)"/g)) {
    if (!file.endsWith("i18n.rs")) used.add(JSON.parse(`"${m[1]}"`));
  }
  const code = text.split(/#\[cfg\(test\)\]\s*(?:pub\s+)?mod \w+ \{/)[0];
  if (/(^|\/)(\w*tests?|test_server)\.rs$/.test(file) || file.endsWith("i18n.rs")) continue;
  code.split("\n").forEach((line, i) => {
    const bare = line.replace(/\/\/.*$/, "");
    if (!/"[^"]*[가-힣][^"]*"/.test(bare)) return;
    // 줄을 나눈 tr! 호출은 윗줄을 함께 본다.
    const before = code.split("\n").slice(Math.max(0, i - 1), i + 1).join(" ");
    if (!/\btr!\(/.test(before) && !/\/\/ i18n-ignore/.test(line)) errors.push(`${file}:${i + 1}: tr! 없는 문구: ${bare.trim()}`);
  });
}

const marks = (s) => [...s.matchAll(/\{\{\w+\}\}|<\/?[bc]>/g)].map((m) => m[0]).sort().join(" ");
for (const key of used) {
  if (!(key in en)) errors.push(`번역 없음: ${JSON.stringify(key)}`);
}
for (const [key, value] of Object.entries(en)) {
  if (!used.has(key)) errors.push(`쓰지 않는 번역: ${JSON.stringify(key)}`);
  const plural = typeof value === "object";
  for (const text of plural ? [value.other] : [value]) {
    if (marks(text) !== marks(key)) errors.push(`표시가 다름: ${JSON.stringify(key)} → ${JSON.stringify(text)}`);
    if (HANGUL.test(text)) errors.push(`번역에 한글이 남음: ${JSON.stringify(key)}`);
  }
}

if (errors.length) {
  console.error(errors.join("\n"));
  console.error(`\n${errors.length}건`);
  process.exit(1);
}
console.log(`번역 확인 완료: ${used.size}개`);

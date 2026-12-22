import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = path.join(appDir, 'data');

const sandbox = { window: {} };
vm.createContext(sandbox);

const lessonFiles = fs.readdirSync(dataDir)
  .filter(f => /^lesson\d+\.js$/.test(f))
  .sort((a, b) => Number(a.match(/\d+/)[0]) - Number(b.match(/\d+/)[0]));

for (const file of [...lessonFiles, 'units.js', 'kosoado.js', 'categories.js']) {
  const code = fs.readFileSync(path.join(dataDir, file), 'utf8');
  vm.runInContext(code, sandbox, { filename: file });
}

const ttsSet = new Set();
const add = (text) => {
  if (typeof text === 'string' && text.trim()) {
    ttsSet.add(text.trim());
  }
};

for (const lesson of sandbox.window.JP_LESSONS || []) {
  for (const g of lesson.grammar || []) {
    add(g.patternTts);
    for (const ex of g.examples || []) add(ex.tts || ex.kana || ex.jp);
  }
  for (const grp of lesson.inClassGroups || []) {
    for (const it of grp.items || []) add(it.tts || it.kana || it.jp);
  }
  for (const it of lesson.vocab || []) {
    add(it.tts || it.kana || it.jp);
  }
  for (const b of lesson.texts?.basic || []) add(b.tts || b.kana || b.jp);
  for (const d of lesson.texts?.dialogs || []) {
    for (const ln of d.lines || []) add(ln.tts || ln.kana || ln.jp);
  }
  for (const ln of lesson.texts?.applied || []) add(ln.tts || ln.kana || ln.jp);
}

for (const row of sandbox.window.JP_KOSOADO?.rows || []) {
  for (const c of row.cells || []) add(c.tts);
}
for (const n of sandbox.window.JP_KOSOADO?.notes || []) {
  add(n.example?.tts);
}
for (const u of sandbox.window.JP_UNITS || []) {
  for (const ln of u.article || []) add(ln.tts || ln.kana || ln.jp);
  for (const ln of u.sceneDialog?.lines || []) add(ln.tts || ln.kana || ln.jp);
  for (const it of u.wordSpring?.items || []) add(it.tts || it.kana || it.jp);
  for (const g of u.grammarSummary || []) add(g.example?.tts);
  for (const p of u.pitfalls || []) add(p.tts);
}
for (const sec of sandbox.window.JP_CATEGORIES?.sections || []) {
  for (const grp of sec.groups || []) {
    for (const it of grp.items || []) add(it.tts || it.kana || it.jp);
  }
}

const list = Array.from(ttsSet);
console.log(JSON.stringify(list, null, 2));

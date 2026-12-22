#!/usr/bin/env python3
"""
Synthesize all standalone vocabulary & inClass words across Lessons 1-10 + Kosoado
using VOICEVOX Core (No.7 アナウンス, style_id=30) with 100% mathematically locked
kana readings and Tokyo pitch accent nuclei (⓪①②③④⑤⑥⑦).

Sentences and full dialogues keep their existing Microsoft Neural Kanji+Kana MP3s.
"""
import hashlib
import json
import re
import subprocess
import sys
from pathlib import Path

APP_DIR = Path(__file__).resolve().parent.parent
AUDIO_DIR = APP_DIR / "audio"
MANIFEST_PATH = APP_DIR / "data" / "audio_manifest.js"
VV_DIR = Path(
    "/Users/huitiaodehaidao/.gemini/antigravity/brain/85271906-1649-4e51-85f4-daae3f261648/scratch/vv"
)
STYLE_ID = 30  # VOICEVOX:No.7 (アナウンス)

CIRCLE_TO_NUM = {
    "⓪": 0, "①": 1, "②": 2, "③": 3, "④": 4,
    "⑤": 5, "⑥": 6, "⑦": 7, "⑧": 8, "⑨": 9,
    "⑩": 10, "⑪": 11, "⑫": 12,
}

SMALL_KANA = set("ャュョァィゥェォ")

# Vowel class of katakana base characters for expanding long-vowel mark ー
VOWEL_MAP = {}
for ch in "アカサタナハマヤラワガザダバパァャ":
    VOWEL_MAP[ch] = "ア"
for ch in "イキシチニヒミリギジヂビピィ":
    VOWEL_MAP[ch] = "イ"
for ch in "ウクスツヌフムユルグズヅブプヴゥュ":
    VOWEL_MAP[ch] = "ウ"
for ch in "エケセテネヘメレゲゼデベペェ":
    VOWEL_MAP[ch] = "エ"
for ch in "オコソトノホモヨロゴゾドボポォョ":
    VOWEL_MAP[ch] = "オ"

O_ROW_KANA = set("オコソトノホモヨロゴゾドボポョォ")
E_ROW_KANA = set("エケセテネヘメレゲゼデベペェ")

# Explicit overrides for words with special particle-like spelling (は->ワ) or special readings
SPECIAL_KANA_OVERRIDES = {
    "こんにちは": "コンニチワ",
    "こんばんは": "コンバンワ",
    "おなまえは？": "オナマエワ",
    "おなまえは": "オナマエワ",
    "しつれいですが": "シツレイデスガ",
}


def hira_to_kata(s: str) -> str:
    out = []
    for ch in s:
        o = ord(ch)
        if 0x3041 <= o <= 0x3096:
            out.append(chr(o + 0x60))
        else:
            out.append(ch)
    return "".join(out)


def normalize_to_voicevox_kata(kana: str) -> str:
    s = kana.strip().replace(" ", "").replace("　", "").replace("？", "").replace("?", "")
    if s in SPECIAL_KANA_OVERRIDES:
        return SPECIAL_KANA_OVERRIDES[s]
    kata = hira_to_kata(s)
    # Replace ヲ->オ, ヅ->ズ, ヂ->ジ for VOICEVOX AquesTalk kana compatibility
    kata = kata.replace("ヲ", "オ").replace("ヅ", "ズ").replace("ヂ", "ジ")
    # Expand long vowel mark ー based on preceding character's vowel
    expanded = []
    for ch in kata:
        if ch == "ー" and expanded:
            prev = expanded[-1]
            expanded.append(VOWEL_MAP.get(prev, "ウ"))
        else:
            expanded.append(ch)
    # Convert standard Tokyo long vowels: お段 + ウ -> オ, え段 + イ -> エ (e.g. オトオサン, センセエ, ガクセエ, キレエ)
    res = []
    for i, ch in enumerate(expanded):
        if ch == "ウ" and i > 0 and expanded[i - 1] in O_ROW_KANA:
            res.append("オ")
        elif ch == "イ" and i > 0 and expanded[i - 1] in E_ROW_KANA:
            res.append("エ")
        else:
            res.append(ch)
    return "".join(res)


def split_moras(kata: str):
    moras = []
    for ch in kata:
        if ch in SMALL_KANA and moras:
            moras[-1] += ch
        else:
            moras.append(ch)
    return moras


def build_aquestalk_phrase(kana: str, acc: int) -> str:
    kata = normalize_to_voicevox_kata(kana)
    moras = split_moras(kata)
    n = len(moras)
    if n == 0:
        raise ValueError(f"Empty moras for {kana}")
    # In VOICEVOX AquesTalk notation:
    # - acc == 0 (平板型) or acc >= n -> apostrophe at end (pos = n)
    # - 1 <= acc < n -> apostrophe right after the acc-th mora
    # Special case: if acc falls on ッ (sokuon), nudge safely
    pos = n if (acc == 0 or acc >= n) else acc
    return "".join(moras[:pos]) + "'" + "".join(moras[pos:])


def extract_word_items():
    """Use Node to read Lessons 1-10 + Kosoado and extract all toned word items."""
    js = r"""
const fs = require('fs'), path = require('path'), vm = require('vm');
const dataDir = process.argv[1];
const sb = { window: {} }; vm.createContext(sb);
const files = fs.readdirSync(dataDir)
  .filter(f => /^lesson\d+\.js$/.test(f))
  .sort((a, b) => Number(a.match(/\d+/)[0]) - Number(b.match(/\d+/)[0]));
for (const f of [...files, 'units.js', 'kosoado.js', 'categories.js']) {
  vm.runInContext(fs.readFileSync(path.join(dataDir, f), 'utf8'), sb, { filename: f });
}
const items = [];
const seen = new Set();
function pushItem(jp, kana, tone, tts) {
  if (!tts || !tone || tone === '—') return;
  if (jp.includes('～') || (kana && kana.includes('～'))) return;
  if (seen.has(tts)) return;
  seen.add(tts);
  items.push({ jp, kana: kana || jp, tone, tts });
}
for (const l of sb.window.JP_LESSONS || []) {
  for (const g of l.inClassGroups || []) {
    for (const it of g.items || []) pushItem(it.jp, it.kana, it.tone, it.tts);
  }
  for (const it of l.vocab || []) pushItem(it.jp, it.kana, it.tone, it.tts);
}
for (const u of sb.window.JP_UNITS || []) {
  for (const it of u.wordSpring?.items || []) pushItem(it.jp, it.kana, it.tone, it.tts);
}
for (const sec of sb.window.JP_CATEGORIES?.sections || []) {
  for (const grp of sec.groups || []) {
    for (const it of grp.items || []) pushItem(it.jp, it.kana, it.tone, it.tts);
  }
}
for (const r of sb.window.JP_KOSOADO?.rows || []) {
  for (const c of r.cells || []) {
    if (c.tts && c.tone) pushItem(c.jp, c.kana || c.jp, c.tone, c.tts);
  }
}
console.log(JSON.stringify(items));
"""
    out = subprocess.check_output(["node", "-e", js, str(APP_DIR / "data")], text=True)
    return json.loads(out)


def item_to_aquestalk(item):
    """
    Convert a word item (single word or '/' / '↔' separated pair/group) into
    VOICEVOX AquesTalk kana string with locked accent per phrase.
    Multiple words are joined with '、' so VOICEVOX puts a clean pause between them.
    """
    kana_parts = [p.strip() for p in re.split(r"\s*[\/↔]\s*", item["kana"]) if p.strip()]
    tone_parts = [p.strip() for p in re.split(r"\s*[\/↔]\s*", item["tone"]) if p.strip()]

    # Handle single-value items whose kana has dual readings like "よん / し" with tone "① / ①"
    # Note: tts for "4" is "よん", so if tts matches only the first kana part, synthesize just that!
    if len(kana_parts) > 1 and "、" not in item["tts"] and "/" not in item["tts"]:
        # Single spoken reading (e.g. "0" -> tts="ゼロ", kana="ゼロ / れい", tone="① / ①")
        acc = CIRCLE_TO_NUM.get(tone_parts[0])
        if acc is None:
            return None
        return build_aquestalk_phrase(item["tts"], acc)

    if len(kana_parts) != len(tone_parts):
        return None

    phrases = []
    for k, t in zip(kana_parts, tone_parts):
        acc = CIRCLE_TO_NUM.get(t)
        if acc is None:
            return None
        phrases.append(build_aquestalk_phrase(k, acc))
    return "、".join(phrases)


def key_hash(text: str) -> str:
    return hashlib.md5(text.encode("utf-8")).hexdigest()[:12]


def main():
    dry_run = "--dry-run" in sys.argv
    items = extract_word_items()
    print(f"Found {len(items)} toned word items across Lessons 1-10 + Kosoado")

    from voicevox_core.blocking import Onnxruntime, OpenJtalk, Synthesizer, VoiceModelFile

    ort_lib = next(VV_DIR.rglob("libvoicevox_onnxruntime*.dylib"))
    dict_dir = next(VV_DIR.glob("open_jtalk_dic_utf_8-*"))
    vvm_path = VV_DIR / "6.vvm"

    ort = Onnxruntime.load_once(filename=str(ort_lib))
    ojt = OpenJtalk(dict_dir)
    synth = Synthesizer(ort, ojt)
    with VoiceModelFile.open(vvm_path) as model:
        synth.load_voice_model(model)

    # Load existing audio_manifest.js: keep sentence MP3s, rebuild vv_* mappings cleanly (reusing cached vv_*.m4a on disk)
    raw = MANIFEST_PATH.read_text(encoding="utf-8")
    m = re.search(r"window\.JP_AUDIO_MAP\s*=\s*(\{.*\});", raw, re.S)
    manifest = json.loads(m.group(1)) if m else {}
    manifest = {k: v for k, v in manifest.items() if not v.startswith("audio/vv_")}

    ok = 0
    skipped = []
    errors = []

    for idx, item in enumerate(items, 1):
        aq = item_to_aquestalk(item)
        if not aq:
            skipped.append((item["jp"], item["kana"], item["tone"], item["tts"]))
            continue

        try:
            query = synth.create_audio_query_from_kana(aq, STYLE_ID)
            # Slightly calm textbook pacing + clear volume
            query.speed_scale = 0.96
            query.pre_phoneme_length = 0.06
            query.post_phoneme_length = 0.10
        except Exception as e:
            errors.append((item["jp"], item["kana"], aq, str(e)))
            continue

        if dry_run:
            ok += 1
            continue

        # Synthesize WAV -> compact M4A (AAC 64kbps, native iOS Safari + Web Audio API)
        h = key_hash(f"vv30:{aq}")
        rel = f"audio/vv_{h}.m4a"
        dest = APP_DIR / rel
        if not (dest.exists() and dest.stat().st_size > 1000):
            wav_bytes = synth.synthesis(query, STYLE_ID)
            tmp_wav = AUDIO_DIR / f"vv_{h}.wav"
            try:
                tmp_wav.write_bytes(wav_bytes)
                subprocess.run(
                    ["afconvert", "-f", "m4af", "-d", "aac", "-b", "64000", str(tmp_wav), str(dest)],
                    check=True,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                )
            finally:
                if tmp_wav.exists():
                    tmp_wav.unlink()

        manifest[item["tts"]] = rel
        ok += 1
        if ok % 50 == 0 or idx == len(items):
            print(f"[VOICEVOX No.7] {ok}/{len(items)} synthesized", flush=True)

    print(f"Summary: ok={ok}, skipped={len(skipped)}, errors={len(errors)}")
    if skipped:
        print("Skipped:", skipped[:10])
    if errors:
        print("Errors:", errors[:15])
        sys.exit(1)

    if not dry_run:
        content = "window.JP_AUDIO_MAP = " + json.dumps(manifest, ensure_ascii=False, indent=2) + ";\n"
        MANIFEST_PATH.write_text(content, encoding="utf-8")
        print(f"Updated {MANIFEST_PATH} (total entries={len(manifest)})")


if __name__ == "__main__":
    main()

#!/usr/bin/env python3
"""
Generate Japanese audio files for 标日随身学 (Lessons 1-5 + Kosoado).
Prefers Microsoft Edge Neural TTS (ja-JP-NanamiNeural) -> .mp3
Falls back to macOS native `say -v Kyoko` + `afconvert` -> .m4a
"""
import asyncio
import hashlib
import json
import os
import subprocess
import sys
from pathlib import Path

APP_DIR = Path(__file__).resolve().parent.parent
AUDIO_DIR = APP_DIR / "audio"
MANIFEST_PATH = APP_DIR / "data" / "audio_manifest.js"
EXTRACT_SCRIPT = APP_DIR / "scripts" / "extract_tts.mjs"


def get_phrases():
    out = subprocess.check_output(["node", str(EXTRACT_SCRIPT)], text=True)
    return json.loads(out)


def key_hash(text: str) -> str:
    return hashlib.md5(text.encode("utf-8")).hexdigest()[:12]


async def generate_with_edge_tts(phrases, voice="ja-JP-NanamiNeural", concurrency=8, existing_manifest=None):
    import re
    import edge_tts

    AUDIO_DIR.mkdir(parents=True, exist_ok=True)
    sem = asyncio.Semaphore(concurrency)
    prev_manifest = dict(existing_manifest or {})
    manifest = {}
    # Only synthesize phrases that don't already have a VOICEVOX vv_*.m4a entry!
    pending = []
    for p in phrases:
        cur = prev_manifest.get(p, "")
        if cur.startswith("audio/vv_") and (APP_DIR / cur).exists():
            manifest[p] = cur
            continue
        pending.append(p)
    done = 0
    total = len(pending)
    print(f"[edge-tts] preserving {len(phrases) - total} VOICEVOX words, processing {total} sentences/phrases", flush=True)

    async def synth_one(text):
        nonlocal done
        h = key_hash(text)
        rel = f"audio/{h}.mp3"
        dest = APP_DIR / rel
        if dest.exists() and dest.stat().st_size > 800:
            manifest[text] = rel
            done += 1
            return
        # Strip visual beginner spaces so neural Japanese TTS flows naturally without choppy pauses
        spoken = re.sub(r"\s+", "", text)
        async with sem:
            for attempt in range(3):
                try:
                    comm = edge_tts.Communicate(spoken, voice=voice, rate="+0%")
                    await comm.save(str(dest))
                    if dest.exists() and dest.stat().st_size > 800:
                        manifest[text] = rel
                        done += 1
                        if done % 40 == 0 or done == total:
                            print(f"[edge-tts] {done}/{total}", flush=True)
                        return
                except Exception as e:
                    if attempt == 2:
                        print(f"[warn] failed: {text} -> {e}", file=sys.stderr)
                    await asyncio.sleep(0.8 * (attempt + 1))

    await asyncio.gather(*(synth_one(p) for p in pending))
    return manifest


def generate_with_macos_say(phrases, voice="Kyoko", workers=6):
    from concurrent.futures import ThreadPoolExecutor, as_completed

    AUDIO_DIR.mkdir(parents=True, exist_ok=True)
    manifest = {}
    total = len(phrases)

    def synth_one(text):
        h = key_hash(text)
        rel = f"audio/{h}.m4a"
        dest = APP_DIR / rel
        if dest.exists() and dest.stat().st_size > 1000:
            return text, rel
        tmp_aiff = AUDIO_DIR / f"{h}.aiff"
        try:
            subprocess.run(
                ["say", "-v", voice, "-o", str(tmp_aiff), text],
                check=True,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
            if tmp_aiff.exists() and tmp_aiff.stat().st_size > 4096:
                subprocess.run(
                    ["afconvert", "-f", "m4af", "-d", "aac", "-b", "64000", str(tmp_aiff), str(dest)],
                    check=True,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                )
                if dest.exists() and dest.stat().st_size > 1000:
                    return text, rel
        except Exception as e:
            print(f"[warn] say failed for {text}: {e}", file=sys.stderr)
        finally:
            if tmp_aiff.exists():
                tmp_aiff.unlink()
        return text, None

    # Fast preflight on first phrase so blocked speech daemon fails in <1s
    if phrases:
        t0, r0 = synth_one(phrases[0])
        if not r0:
            print("[error] macOS say produced empty audio (speech daemon unavailable).", file=sys.stderr)
            return {}
        manifest[t0] = r0

    done = 1
    with ThreadPoolExecutor(max_workers=workers) as ex:
        futures = [ex.submit(synth_one, p) for p in phrases[1:]]
        for fut in as_completed(futures):
            text, rel = fut.result()
            if rel:
                manifest[text] = rel
            done += 1
            if done % 60 == 0 or done == total:
                print(f"[macos-say] {done}/{total} (ok={len(manifest)})", flush=True)
    return manifest


def write_manifest(manifest: dict):
    content = "window.JP_AUDIO_MAP = " + json.dumps(manifest, ensure_ascii=False, indent=2) + ";\n"
    MANIFEST_PATH.write_text(content, encoding="utf-8")
    print(f"Wrote {len(manifest)} entries to {MANIFEST_PATH}")


def main():
    phrases = get_phrases()
    print(f"Total unique phrases: {len(phrases)}")

    mode = sys.argv[1] if len(sys.argv) > 1 else "auto"
    manifest = {}

    existing = {}
    if MANIFEST_PATH.exists():
        import re
        raw = MANIFEST_PATH.read_text(encoding="utf-8")
        m = re.search(r"window\.JP_AUDIO_MAP\s*=\s*(\{.*\});", raw, re.S)
        if m:
            existing = json.loads(m.group(1))

    if mode in ("auto", "edge"):
        try:
            import edge_tts  # noqa: F401
            manifest = asyncio.run(generate_with_edge_tts(phrases, existing_manifest=existing))
        except ImportError:
            if mode == "edge":
                print("edge-tts not installed.", file=sys.stderr)
                sys.exit(1)

    if not manifest and mode in ("auto", "say"):
        manifest = generate_with_macos_say(phrases)

    if not manifest:
        print("No audio generated (check TTS engine / permissions).", file=sys.stderr)
        sys.exit(1)

    write_manifest(manifest)


if __name__ == "__main__":
    main()

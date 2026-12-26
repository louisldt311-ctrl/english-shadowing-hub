"""
Helper CLI tool: Fetch transcript for any YouTube video and export a JSON file
ready to import directly into English Shadowing Hub via "Import JSON".

Usage:
    pip install youtube-transcript-api
    python tools/fetch_youtube.py "https://www.youtube.com/watch?v=VIDEO_ID" --title "My Lesson"
"""
import argparse
import json
import re
import sys
from pathlib import Path


def extract_video_id(url_or_id: str) -> str:
    s = url_or_id.strip()
    if re.fullmatch(r"[A-Za-z0-9_-]{11}", s):
        return s
    for pattern in (
        r"[?&]v=([A-Za-z0-9_-]{11})",
        r"youtu\.be/([A-Za-z0-9_-]{11})",
        r"youtube\.com/embed/([A-Za-z0-9_-]{11})",
        r"youtube\.com/shorts/([A-Za-z0-9_-]{11})",
        r"youtube\.com/live/([A-Za-z0-9_-]{11})",
    ):
        m = re.search(pattern, s)
        if m:
            return m.group(1)
    raise ValueError(f"Could not extract YouTube video ID from: {url_or_id}")


def fetch_lines(video_id: str, langs: list[str]) -> list[dict]:
    try:
        from youtube_transcript_api import YouTubeTranscriptApi
    except ImportError:
        print("Missing dependency. Run: pip install youtube-transcript-api", file=sys.stderr)
        sys.exit(1)

    # Support both v1.x (instance.fetch) and legacy v0.6.x (get_transcript)
    api = YouTubeTranscriptApi()
    if hasattr(api, "fetch"):
        fetched = api.fetch(video_id, languages=langs)
        raw = [{"start": item.start, "text": item.text} for item in fetched]
    else:
        raw = YouTubeTranscriptApi.get_transcript(video_id, languages=langs)

    lines = []
    for item in raw:
        text = re.sub(r"\s+", " ", item["text"]).strip()
        if text:
            lines.append({"time": round(float(item["start"]), 2), "text": text})
    return lines


def format_raw_transcript(lines: list[dict]) -> str:
    out = []
    for item in lines:
        sec = int(item["time"])
        m, s = divmod(sec, 60)
        h, m = divmod(m, 60)
        ts = f"{h}:{m:02d}:{s:02d}" if h else f"{m}:{s:02d}"
        out.append(f"{ts} {item['text']}")
    return "\n".join(out)


def main():
    parser = argparse.ArgumentParser(description="Export YouTube transcript to Shadowing Hub JSON.")
    parser.add_argument("url", help="YouTube URL or 11-character video ID")
    parser.add_argument("--title", default="", help="Lesson title (optional)")
    parser.add_argument("--category", default="YouTube Study", help="Category/tag")
    parser.add_argument("--lang", default="en,en-US,en-GB", help="Comma-separated preferred languages")
    parser.add_argument("--out", default="", help="Output JSON file path")
    args = parser.parse_args()

    video_id = extract_video_id(args.url)
    langs = [x.strip() for x in args.lang.split(",") if x.strip()]
    lines = fetch_lines(video_id, langs)

    payload = {
        "videoId": video_id,
        "sourceUrl": f"https://www.youtube.com/watch?v={video_id}",
        "title": args.title or f"YouTube Lesson ({video_id})",
        "category": args.category,
        "rawTranscript": format_raw_transcript(lines),
        "lines": lines,
        "notes": "",
        "vocab": [],
    }

    out_path = Path(args.out or f"lesson_{video_id}.json")
    out_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"Saved {len(lines)} lines to {out_path.resolve()}")


if __name__ == "__main__":
    main()

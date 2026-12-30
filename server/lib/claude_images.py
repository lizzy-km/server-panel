#!/usr/bin/env python3
"""Installed by Server Panel next to the worker: turns a prompt and its images into Claude Code's stream-json input, and reads the answer back.

  claude_images.py input <prompt file> <images file, one "media-type<TAB>base64" per line>
  claude_images.py result <stream-json output file>     # prints the answer; exit 1 (and prints why) when it failed
"""
import json
import sys


def make_input(prompt_file, images_file):
    content = []
    with open(images_file, encoding="ascii") as f:
        for line in f:
            media, data = line.rstrip("\n").split("\t")
            content.append({"type": "image", "source": {"type": "base64", "media_type": media, "data": data}})
    with open(prompt_file, encoding="utf-8", errors="replace") as f:
        content.append({"type": "text", "text": f.read()})
    print(json.dumps({"type": "user", "message": {"role": "user", "content": content}}))


def read_result(events_file):
    result = None
    with open(events_file, encoding="utf-8", errors="replace") as f:
        for line in f:
            try:
                event = json.loads(line)
            except ValueError:
                continue
            if isinstance(event, dict) and event.get("type") == "result":
                result = event
    if result is None:
        print("Claude gave no answer")
        return 1
    text = result.get("result") or result.get("subtype") or "Claude failed"
    sys.stdout.buffer.write(text.encode("utf-8", "replace"))
    return 1 if result.get("is_error") or result.get("subtype") != "success" else 0


if __name__ == "__main__":
    if sys.argv[1] == "input":
        make_input(sys.argv[2], sys.argv[3])
    else:
        sys.exit(read_result(sys.argv[2]))

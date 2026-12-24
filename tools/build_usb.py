#!/usr/bin/env python3
"""Build a single, offline SnowGauge USB recovery page. No third-party packages."""
import argparse
from pathlib import Path
import re

app = Path(__file__).resolve().parents[1] / 'docs' / 'app'


def inline(match):
    code = (app / match[1]).read_text(encoding='utf-8')
    if '</script' in code.lower():
        raise ValueError(match[1])
    return '<script>\n' + code + '\n</script>'


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path, nargs='?', default=Path('SnowGauge-USB.html'))
    dest = parser.parse_args().output
    source = (app / 'usb.html').read_text(encoding='utf-8')
    page = re.sub(r'<script src="([a-z]+\.js)(?:\?v=[\w.-]+)?"></script>', inline, source)
    assert 'script src=' not in page
    dest.write_text(page, encoding='utf-8')
    print(dest)

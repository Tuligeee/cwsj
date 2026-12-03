#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""单张缩略图：make_thumb.py <源文件> <目标.webp> [长边=240]

上传钩子用（node spawn 调用），也可手动补图。
已存在则直接跳过（幂等）；失败退出码非 0，调用方忽略即可。
"""
import os
import sys

from PIL import Image

Image.MAX_IMAGE_PIXELS = 200_000_000


def main():
    if len(sys.argv) < 3:
        print('usage: make_thumb.py <src> <dst.webp> [size]', file=sys.stderr)
        return 2
    src, dst = sys.argv[1], sys.argv[2]
    size = int(sys.argv[3]) if len(sys.argv) > 3 else 240
    if os.path.exists(dst):
        return 0
    im = Image.open(src)
    im.load()
    if im.mode not in ('RGB', 'L'):
        im = im.convert('RGB')
    w, h = im.size
    s = min(1.0, float(size) / max(w, h))
    if s < 1.0:
        im = im.resize((max(1, int(round(w * s))), max(1, int(round(h * s)))), Image.LANCZOS)
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    tmp = dst + '.part'
    im.save(tmp, 'WEBP', quality=72, method=4)
    os.replace(tmp, dst)
    return 0


if __name__ == '__main__':
    sys.exit(main())

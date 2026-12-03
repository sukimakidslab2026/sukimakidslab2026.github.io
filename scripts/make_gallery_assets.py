#!/usr/bin/env python3
"""
ギャラリー（ワークショップの様子）の写真を、サイトで使う「軽い画像」に変換する。

  python3 scripts/make_gallery_assets.py

入力（元の写真。大きいので、GitHubには送りません＝.gitignore で除外しています）
  gallery-images/*.jpg（.jpeg・.png・.webp も可）

出力（サイトが読み込む画像。これはGitHubに送ります）
  assets/gallery/<名前>-720.webp, <名前>-1080.webp, <名前>-1440.webp
  ・同じ写真を3つの大きさで作ります。ブラウザが、画面の幅と細かさに合わせて、1つだけを選んで読み込みます（スマートフォンでは、小さいほう）。
  ・元の写真より大きくはしません（元の横幅が 1440px より小さい写真は、元の横幅が、いちばん大きい画像になります）。
  ・写真の向き（縦・横）を正しくそろえ、色を sRGB にそろえます。
  ・撮影の情報（カメラの機種・撮影日時・位置情報などの EXIF・XMP）と、色の情報（ICC）は、すべて取り除きます（公開しないため）。
  ・gallery-images/ に、もうない写真の画像は、assets/gallery/ から消します。

写真の順番と、写真の説明（alt）は、gallery/index.html に書きます。このスクリプトは、HTMLに書く src・srcset・width・height を表示します。
写真を足す・差し替える手順は、README の「ギャラリー（ワークショップの様子）」を見てください。

必要なもの：Python 3 と Pillow（pip3 install pillow）
"""
import glob
import io
import os
import re
import struct
import sys

try:
    from PIL import Image, ImageCms, ImageOps
except ImportError:
    sys.exit("Pillow が必要です。次を実行してから、もう一度お試しください：  pip3 install pillow")

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "gallery-images")
OUT = os.path.join(ROOT, "assets", "gallery")
WIDTHS = (720, 1080, 1440)   # 出力の横幅（px）。スマートフォン（2倍・3倍の細かさ）・パソコンの広い画面に合わせた3つ
QUALITY = 80                 # WebPの画質（0〜100）。写真は 80 で、見た目の差がほとんどなく、軽くなります
SRGB = ImageCms.createProfile("sRGB")


def slug(stem):
    """出力の名前：英小文字・数字・ハイフンだけにする（日本語の名前の写真は、photo-1 のような名前になります）。"""
    name = re.sub(r"[^a-z0-9]+", "-", stem.lower()).strip("-")
    return name


def to_srgb(img):
    """色の情報（ICC）が sRGB 以外（Adobe RGB・Display P3 など）なら、sRGB に変換する（変換しないと、色がくすんで見えるため）。"""
    icc = img.info.get("icc_profile")
    if not icc:
        return img.convert("RGB")
    try:
        src = ImageCms.ImageCmsProfile(io.BytesIO(icc))
        desc = ImageCms.getProfileDescription(src).strip()
    except Exception:
        return img.convert("RGB")
    if "srgb" in desc.lower().replace(" ", ""):
        return img.convert("RGB")
    print(f"    色を {desc} から sRGB に変換します")
    return ImageCms.profileToProfile(img.convert("RGB"), src, SRGB, outputMode="RGB")


def webp_chunks(path):
    """WebPのファイルの中の、まとまり（チャンク）の名前の一覧（EXIF・XMP・ICCP が残っていないかを確かめるため）。"""
    with open(path, "rb") as f:
        data = f.read()
    if data[:4] != b"RIFF" or data[8:12] != b"WEBP":
        raise ValueError(f"{path} は、WebPの形式ではありません")
    names, pos = [], 12
    while pos + 8 <= len(data):
        fourcc, size = data[pos:pos + 4], struct.unpack("<I", data[pos + 4:pos + 8])[0]
        names.append(fourcc.decode("latin-1"))
        pos += 8 + size + (size & 1)
    return names


def main():
    sources = sorted(p for p in glob.glob(os.path.join(SRC, "*")) if p.lower().endswith((".jpg", ".jpeg", ".png", ".webp")))
    if not sources:
        sys.exit("gallery-images/ に、写真（.jpg・.jpeg・.png・.webp）がありません。")
    os.makedirs(OUT, exist_ok=True)
    made, total = set(), 0
    names = {}
    for path in sources:
        name = slug(os.path.splitext(os.path.basename(path))[0]) or f"photo-{len(names) + 1}"
        if name in names:
            sys.exit(f"出力の名前が重なります：{os.path.basename(path)} と {os.path.basename(names[name])}（ファイルの名前を変えてください）")
        names[name] = path
        img = to_srgb(ImageOps.exif_transpose(Image.open(path)))
        widths = sorted({w for w in WIDTHS if w < img.width} | {min(max(WIDTHS), img.width)})
        print(f"  {os.path.basename(path)}（{img.width} × {img.height}）")
        srcset = []
        for w in widths:
            h = round(img.height * w / img.width)
            out_name = f"{name}-{w}.webp"
            out_path = os.path.join(OUT, out_name)
            # exif・xmp・icc_profile を渡さないので、撮影の情報も色の情報も、書き込まれません
            img.resize((w, h), Image.LANCZOS).save(out_path, "WEBP", quality=QUALITY, method=6)
            left = {"EXIF", "XMP ", "ICCP"} & set(webp_chunks(out_path))
            if left:
                sys.exit(f"{out_name} に、撮影・色の情報（{sorted(left)}）が残っています")
            made.add(out_name)
            total += os.path.getsize(out_path)
            srcset.append((w, h, out_name, os.path.getsize(out_path)))
        mid = next((s for s in srcset if s[0] == 1080), srcset[-1])
        print(f"    src=\"../assets/gallery/{mid[2]}\" width=\"{mid[0]}\" height=\"{mid[1]}\"")
        print("    srcset=\"" + ", ".join(f"../assets/gallery/{n} {w}w" for w, _, n, _ in srcset) + "\"")
        print("    " + " / ".join(f"{w}px：{size // 1024} KB" for w, _, _, size in srcset))
    for old in sorted(glob.glob(os.path.join(OUT, "*.webp"))):
        if os.path.basename(old) not in made:
            os.remove(old)
            print(f"  gallery-images/ にない写真の画像を消しました：assets/gallery/{os.path.basename(old)}")
    print(f"写真 {len(sources)} 枚 → 画像 {len(made)} 個（合計 {total // 1024} KB）を、assets/gallery/ に作りました。撮影の情報（EXIF・XMP・位置情報）は入っていません。")
    print("次の作業： gallery/index.html の写真の一覧を直す → python3 scripts/stamp_assets.py → python3 scripts/check_site.py")


if __name__ == "__main__":
    main()

"""
Builds src/lib/pdf-cjk-font.ttf.br: the face PDFs draw Chinese, Japanese and Korean text in, where Instrument Sans
has no glyph (src/lib/pdf-text.ts). From Noto Sans CJK SC Regular, under the SIL Open Font License 1.1 (see
src/lib/pdf-cjk-font.LICENSE, the font's own LICENSE file):

    python3 scripts/pdf-cjk-font.py <NotoSansCJKsc-Regular.otf>

Source: https://github.com/notofonts/noto-cjk (Sans/OTF/SimplifiedChinese/NotoSansCJKsc-Regular.otf, version 2.004,
sha256 2c76254f6fc379fddfce0a7e84fb5385bb135d3e399294f6eeb6680d0365b74b). Needs fontTools 4.69.1 and brotli 1.2.1,
the versions the committed file was built with (another brotli may compress to other bytes).

- Subset to RANGES, with no hinting, layout tables or vertical metrics: the PDFs draw horizontal text glyph by glyph.
- The CFF outlines are converted to TrueType (quadratic) outlines: pdf-lib's subsetter writes a broken font from a
  CID-keyed CFF one, and draws only boxes.
- Every glyph's data is padded to 4 bytes: fontkit's subsetter writes a short loca, which cannot point at an odd offset.
- Brotli-compressed, as a file next to the module that reads it: tsup copies it (and its licence) into dist/, and a
  process reads it only when a document needs it.
"""
import sys
from pathlib import Path

import brotli
from fontTools import subset
from fontTools.pens.cu2quPen import Cu2QuPen
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.ttLib import TTFont, newTable

# Keep in step with CJK in src/lib/pdf-text.ts.
RANGES = [
    (0x3000, 0x303F),  # CJK symbols and punctuation
    (0x3040, 0x30FF),  # Hiragana, Katakana
    (0x3130, 0x318F),  # Hangul compatibility jamo
    (0x31F0, 0x31FF),  # Katakana phonetic extensions
    (0x4E00, 0x9FFF),  # CJK unified ideographs
    (0xAC00, 0xD7A3),  # Hangul syllables
    (0xFF01, 0xFFEF),  # Halfwidth and fullwidth forms
]

if len(sys.argv) != 2:
    sys.exit("usage: python3 scripts/pdf-cjk-font.py <NotoSansCJKsc-Regular.otf>")
font = TTFont(sys.argv[1], recalcTimestamp=False)
options = subset.Options()
options.layout_features = []
options.drop_tables += ["GSUB", "GPOS", "BASE", "VORG", "vhea", "vmtx"]
options.hinting = False
options.glyph_names = False
options.name_IDs = ["*"]
options.notdef_outline = True
options.desubroutinize = True
subsetter = subset.Subsetter(options)
subsetter.populate(unicodes=[cp for lo, hi in RANGES for cp in range(lo, hi + 1)])
subsetter.subset(font)

order = font.getGlyphOrder()
glyphs = font.getGlyphSet()
glyf = newTable("glyf")
glyf.glyphOrder = order
glyf.glyphs = {}
for name in order:
    pen = TTGlyphPen(glyphs)
    glyphs[name].draw(Cu2QuPen(pen, 1.0, reverse_direction=True))
    glyf.glyphs[name] = pen.glyph()
glyf.padding = 4
del font["CFF "]
font.sfntVersion = "\0\1\0\0"
font["glyf"] = glyf
font["loca"] = newTable("loca")
maxp = newTable("maxp")
maxp.tableVersion = 0x00010000
maxp.numGlyphs = len(order)
for field in ("maxZones", "maxTwilightPoints", "maxStorage", "maxFunctionDefs", "maxInstructionDefs", "maxStackElements", "maxSizeOfInstructions", "maxComponentElements", "maxComponentDepth"):
    setattr(maxp, field, 1 if field == "maxZones" else 0)
font["maxp"] = maxp
font["post"].formatType = 3.0
font["head"].glyphDataFormat = 0

out = Path(__file__).resolve().parent.parent / "src" / "lib" / "pdf-cjk-font.ttf.br"
tmp = out.with_suffix(".ttf")
font.save(tmp)
ttf = tmp.read_bytes()
tmp.unlink()
out.write_bytes(brotli.compress(ttf, quality=11))
print(f"{out}: {len(order)} glyphs, {len(ttf)} bytes TrueType, {out.stat().st_size} bytes written")

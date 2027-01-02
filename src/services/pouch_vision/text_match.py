"""Query coverage weighted by distinct catalog styles, independent of title length."""
import math
import re
from collections import Counter, defaultdict

import numpy as np

_TEMPLATE = re.compile(
    r"编号|印刷工艺|烫金工艺|尽显格调|规格|岩茶泡袋|(?:长款?|短款?|宽版|中封|侧封)?泡袋|茶叶袋|茶袋|袋子"
)
# A category is weak evidence even in a small or partially rebuilt catalog.
_CATEGORY = {"肉桂", "大红袍", "水仙", "武夷岩茶", "红茶", "核心产区"}
_GENERIC = {s[i:i+2] for s in _CATEGORY for i in range(len(s)-1)}
_NORMAL = str.maketrans("丛巖紅龍鳳蘭韻葉", "枞岩红龙凤兰韵叶")
_SIMILAR = str.maketrans({"洞": "涧", "涮": "涧", "楼": "桂", "若": "岩", "润": "涧"})


def clean_words(text):
    return [s for s in re.findall(r"[\u4e00-\u9fff]+", _TEMPLATE.sub(" ", text.translate(_NORMAL))) if len(s) >= 2]


def _pairs(words):
    return {w[i:i+2] for w in words for i in range(len(w)-1)}


class TextIndex:
    def __init__(self, items):
        self.docs = []
        styles = defaultdict(set)
        for i, item in enumerate(items):
            words = clean_words(item.get("core_name") or item.get("title") or "")
            words += clean_words(item.get("face_text") or "")
            words += clean_words(item.get("ocr_text") or item.get("ocr_cjk") or "")
            pairs = _pairs(words)
            chars = set("".join(words))
            self.docs.append((pairs, chars, {p.translate(_SIMILAR) for p in pairs}))
            styles[item.get("spu_id", i)].update(pairs | chars)
        freq = Counter(t for terms in styles.values() for t in terms)
        self.idf = {t: math.log1p(len(styles) / count) for t, count in freq.items()}
        self.rare = max(1, math.log1p(len(styles)) * 0.70)

    def score(self, boxes):
        words = clean_words(" ".join(b["cjk"] for b in boxes))
        pairs = _pairs(words)
        scores = np.zeros(len(self.docs), dtype=np.float32)
        if not pairs:
            return scores, 0.0

        # Unknown OCR pairs cannot be reliable rare terms. Keep their partial
        # matches weak, and never allow a generic-only query to dominate vision.
        weights = {p: 0.05 if p.translate(_SIMILAR) in _GENERIC else self.idf.get(p, 0.65) for p in pairs}
        total = sum(weights.values())
        for i, (exact, chars, folded) in enumerate(self.docs):
            matched = 0.0
            for p, weight in weights.items():
                if p in exact:
                    matched += weight
                elif p.translate(_SIMILAR) in folded:
                    matched += 0.55 * weight
                else:
                    matched += weight * sum(0.08 * min(1, self.idf.get(c, 0) / 3) for c in p if c in chars)
            scores[i] = matched / max(1.0, total)
        strength = min(1.0, max(weights.values()) / self.rare) * float(scores.max(initial=0))
        return scores, strength

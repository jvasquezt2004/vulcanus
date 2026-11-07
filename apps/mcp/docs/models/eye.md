# Eye

Understands a photo: what it is, what is in it, how it came out, who is in it, and where to crop it.

```python
from vulcanus.models.eye.main import Eye

eye = Eye.load()                          # 64 MB
photo = eye.analyze("photo.jpg")

print(photo.kind, photo.tags()[:8])
print(photo.scores)                       # aesthetic, keeper, cover: percentiles
print(len(photo.faces), "faces;", photo.has("blurry"), photo.has("sensitive", "strict"))
print(photo.best_crop(1))                 # a square crop, as fractions of the image
```

## Returns

An `Analysis`:

| Field / method | |
|---|---|
| `confidences` | every tag as 0 to 1; **0.5 is the recommended cutoff for every tag and 0.9 a strict one** |
| `has(tag, level="recommended")` | whether the tag clears the cutoff (`"strict"` for 0.9) |
| `tags(level)` | the tags that clear it, most confident first |
| `confidence(tag)` | one tag's value, or `None` if it was not computed |
| `kind` | the photo's type: `photo`, `selfie`, `screenshot`, `receipt`, `document`... |
| `scores` | `aesthetic`, `keeper`, `cover` as percentiles: 0.8 means better than 80% of photos |
| `rotation` | if the photo is turned, how many degrees clockwise (90, 180, 270); turn it back by that much |
| `faces` | `Face(box, landmarks, pose, quality, confidences)`, with tags such as `eyes_closed`, `smiling`, `looking_at_camera` |
| `people`, `pets` | `Detection(label, confidence, box)` |
| `crops` | candidate crops, best first |
| `embedding` | 512 numbers; `a.similarity(b)` is their cosine |
| `best_crop(aspect)` | the best crop with that width:height ratio |

Boxes are fractions of the image. Tags include photo type, keep-or-delete reasons, quality (`sharp`, `blurry`, `bokeh`),
people (`group_shot`, `portrait`, `everyone_smiling`), sensitive content (`sensitive`, `nsfw_explicit`, `weapon`...) and 558 scenes (`dog`, `beach`...).

## Options

`analyze(image, *, parts=("photo", "layout", "faces", "sharpness"), max_faces=20)`

Each part is one or more model runs, so leave out what you don't need. **Tags that need a part you left out are absent,
not false**: for example `blurry` needs `photo`, `faces` and `sharpness`. `image` takes a path, a PIL image or an array.

## Across photos

```python
from vulcanus.models.eye.results import best, duplicates, similar

a, b = eye.analyze("photo.jpg"), eye.analyze("photo.jpg")
print(duplicates([a, b]))                 # groups of near-duplicates, best first: [[0, 1]]
print(best([a, b]))                       # the one to keep
print(similar(a, [a, b], limit=2))        # (index, similarity), most alike first
```

`duplicates(photos, dates=[...])` with capture times (seconds) only groups photos taken within a few seconds of each other.
`photo.model_dump_json()` stores an analysis; `Analysis.model_validate_json(...)` restores it, so a library can be filtered later
without loading the model.

## Good to know

- The keep-or-delete reasons (`forgettable`, `bad_framing`...) are the least reliable tags; use them for suggestions. For
  anything automatic, such as hiding sensitive photos, use the strict level.
- About 0.7 s per photo for all parts on 16 cores.
- Checked against the official JavaScript SDK on a test photo: all 607 tag confidences identical.

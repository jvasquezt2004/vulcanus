# Moderator

Scores an image from 0 to 1 for nudity or sexual content. Tuned to pass swimwear and lingerie while flagging nude and
sexual content.

```python
from vulcanus.models.moderator.main import Moderator

moderator = Moderator.load()              # 9 MB
result = moderator.analyze("photo.jpg")

print(f"score {result.score:.2f}, nsfw={result.nsfw}")
print(result.regions)                     # the five region scores behind it
```

## Returns

A `Moderation`: `score` (the highest relevant region score), `nsfw` (whether it reaches the threshold), and `regions`:
`nipples`, `genitals`, `buttocks`, `nude`, `sex_act`, each 0 to 1. They are decision scores, not calibrated probabilities.

## Options

`analyze(image, *, threshold=0.5, policy="standard", quality="accurate")`

- `image`: a file path, a PIL image, or an array shaped `(height, width, 3 or 4)` of `uint8`. EXIF rotation is applied and
  transparency is discarded.
- `policy="allow_topless"` stops a bare chest alone from flagging; exposed genitals or buttocks, full nudity and sexual
  activity still do.
- `quality` is how many crops are scored and combined by taking the highest: `"fast"` 1, `"balanced"` 4, `"accurate"` 8.
  More crops cost proportionally more and miss less.

## Good to know

- The crops are produced with Pillow's resampler exactly as in training, so Pillow is pinned below version 13 (13.0 changed
  bicubic resampling slightly). The crops match the reference bit for bit.
- Use the score as a signal for review or blurring, not as the last word.

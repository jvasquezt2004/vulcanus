---
name: image-processing
description: Process photos and images on this machine with the Vulcanus image-processing CLI. Use to remove the background from a photo, cut out a product, person, animal or object into a transparent PNG, make a cutout or an alpha mask, or prepare product shots and portraits for compositing, thumbnails or slides.
---

Use the `image-processing` CLI through the shell. In Vulcanus, use the exact invocation prefix for `image-processing`
from the app's CLI capability note. Start with `image-processing list`; `image-processing <command> --help` shows one
command's arguments. Each command prints one line of JSON; exit code 1 means it failed (the reason is on stderr), 2
that it was called wrongly.

## Remove a background

```sh
image-processing remove_background --image-file photos/shoe.jpg
image-processing remove_background --image-file photos/shoe.jpg --output-file cutouts/shoe.png --mask-file cutouts/shoe_mask.png
```

- The result is a transparent PNG at the photo's full resolution (EXIF rotation applied, colour profile kept, GPS and
  other metadata dropped). Without `--output-file` it is `<name>_cutout.png` next to the photo, numbered if taken.
- Files are never replaced by accident: a named output that exists is an error unless you pass `--overwrite`, and the
  input photo is never replaced.
- Check `foreground_fraction` in the result. Near 0 or near 1 means the model found no clear subject: look at the
  cutout before using it, and tell the user rather than presenting it as done.
- It works best on product photos and portraits with one clear subject. Busy scenes, hair, thin or transparent things
  come out rough, and it cannot be told which of several objects to keep. Crop to the subject first when there are
  several.
- For many photos, run it once per file in a shell loop; each call takes about a second.
- The model (Eraser) is licensed for **non-commercial use only** (CC BY-NC 4.0). Mention this when the user's purpose
  looks commercial (a shop's product listings, ads).

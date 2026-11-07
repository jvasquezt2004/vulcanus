# Gist

Tags a short text with topics from a fixed list of 36 (technology, food and cooking, personal finance...). 101 languages.

```python
from vulcanus.models.gist.main import Gist

gist = Gist.load()                        # 81 MB; Gist.load(variant="english") is 15 MB
for topic in gist.classify("How to start a podcast with just your iPhone", top_k=3):
    print(f"{topic.score:.2f}  {topic.name}  ({topic.slug})")
```

## Returns

- `classify(text)` returns a list of `Topic(slug, name, score)`, best first.
- `scores(text)` returns the score of **all** 36 topics as `{slug: score}`.

## Options

`classify(text, *, top_k=3, threshold=None)`. Topics under `threshold` (default: the model's own, 0.5) are left out, except
the best one, which is always returned.

`Gist.load(variant="english")` loads the English-only build, with the same topics and head. Non-Latin text degrades to noise in it.

## A whole channel

`channel_topics` rolls many posts up into the topics a channel is about:

```python
from vulcanus.models.gist.channel import Post, channel_topics

titles = ["Best pasta recipe", "Weeknight dinner ideas", "How to season a pan", "Our trip to Rome"]
posts = [Post(topics=gist.scores(title)) for title in titles]
for topic in channel_topics(posts, top_n=3, min_posts=3):
    print(topic.slug, round(topic.share, 2), topic.post_count)
```

It weights by probability, drops topics under `floor` (5%) of the total, and returns nothing for fewer than `min_posts`
posts. `half_life_days` with `Post.timestamp_millis` favors recent posts.

## Good to know

- Short titles work best. A topic the list doesn't have (fishing, say) comes out low and mixed rather than wrong.
- Scores are independent probabilities, not shares: several topics can be high at once.
- The tokenizer, the embedding lookup and the n-gram features match the reference's oracle files.

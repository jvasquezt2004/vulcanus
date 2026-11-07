from __future__ import annotations

import math
from collections import defaultdict
from typing import Mapping, Sequence

from pydantic import BaseModel


class Post(BaseModel):
    """One post's topic scores (slug -> probability), from `Gist.scores`."""

    topics: Mapping[str, float]
    timestamp_millis: float | None = None  # enables recency weighting


class ChannelTopic(BaseModel):
    slug: str
    share: float  # of the channel's total topical weight, 0..1
    post_count: int  # posts that meaningfully touch this topic


def channel_topics(
    posts: Sequence[Post],
    *,
    top_n: int = 5,
    floor: float = 0.05,
    min_posts: int = 3,
    half_life_days: float = 0.0,
    touch: float = 0.15,
    now_millis: float = 0.0,
) -> list[ChannelTopic]:
    """Roll a channel's per-post topic scores up into a ranked list of channel-level topics.

    Probability-weighted, with optional recency decay (`half_life_days`). A share floor and a
    minimum post count keep one-off posts from characterizing a channel. No model involved.
    """
    if len(posts) < min_posts:
        return []
    decay = math.log(2) / (half_life_days * 86_400_000) if half_life_days > 0 else 0.0
    weight: dict[str, float] = defaultdict(float)
    count: dict[str, int] = defaultdict(int)
    for post in posts:
        w = math.exp(-decay * max(0.0, now_millis - post.timestamp_millis)) if decay > 0 and post.timestamp_millis is not None else 1.0
        for slug, probability in post.topics.items():
            if probability > 0:
                weight[slug] += probability * w
                if probability >= touch:
                    count[slug] += 1
    total = sum(weight.values())
    if total <= 0:
        return []
    topics = [ChannelTopic(slug=s, share=m / total, post_count=count[s]) for s, m in weight.items() if m / total >= floor]
    topics.sort(key=lambda t: (-t.share, t.slug))
    return topics[:top_n]

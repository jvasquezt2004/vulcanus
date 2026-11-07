import time
from typing import Self

from pydantic import BaseModel, Field, model_validator

from vulcanus.mcp.local import Tool
from vulcanus.mcp.tools.text.classify_topics import gist
from vulcanus.models.gist.channel import Post, channel_topics


class SummarizeChannelTopicsArgs(BaseModel):
    posts: list[str] = Field(description="Post titles or short texts in any order.")
    timestamps_millis: list[float] | None = Field(None, description="Optional Unix timestamps in milliseconds, one per post, for recency weighting.")
    top_n: int = Field(5, ge=1, le=36, description="Maximum number of topics to return, from 1 to 36.")
    min_posts: int = Field(3, ge=1, description="Minimum number of posts required to produce a summary.")
    half_life_days: float | None = Field(None, gt=0, description="Optional positive recency half-life in days; requires timestamps to affect weights.")

    @model_validator(mode="after")
    def matching_timestamps(self) -> Self:
        if self.timestamps_millis is not None and len(self.timestamps_millis) != len(self.posts):
            raise ValueError("timestamps_millis must have the same length as posts")
        return self


class ChannelTopicResult(BaseModel):
    slug: str = Field(description="Topic identifier from the fixed taxonomy.")
    name: str = Field(description="Human-readable topic name, or the slug if unavailable.")
    share: float = Field(description="Fraction of total topical weight, from 0 to 1.")
    post_count: int = Field(description="Number of posts with a topic probability of at least 0.15.")


class SummarizeChannelTopicsResult(BaseModel):
    topics: list[ChannelTopicResult] = Field(description="Channel topics ordered by share; topics below 5% are omitted.")


class SummarizeChannelTopics(Tool[SummarizeChannelTopicsArgs, SummarizeChannelTopicsResult]):
    name = "summarize_channel_topics"
    description = "Summarize the topics of a channel from many post titles, returning topic shares and post counts. Fewer than min_posts returns an empty list. For one short text use classify_topics."

    def setup(self) -> None:
        self.model = gist()

    def run(self, args: SummarizeChannelTopicsArgs) -> SummarizeChannelTopicsResult:
        if len(args.posts) < args.min_posts:
            return SummarizeChannelTopicsResult(topics=[])
        posts = [Post(topics=self.model.scores(text), timestamp_millis=args.timestamps_millis[i] if args.timestamps_millis is not None else None)
                 for i, text in enumerate(args.posts)]
        topics = channel_topics(posts, top_n=args.top_n, min_posts=args.min_posts, half_life_days=args.half_life_days or 0, now_millis=time.time() * 1000)
        return SummarizeChannelTopicsResult(topics=[ChannelTopicResult(name=self.model.names.get(t.slug, t.slug), **t.model_dump()) for t in topics])

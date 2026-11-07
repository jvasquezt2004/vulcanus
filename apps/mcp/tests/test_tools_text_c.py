import asyncio

import pytest
from pydantic import ValidationError

from vulcanus.mcp.tools.text.classify_topics import ClassifyTopics, ClassifyTopicsArgs
from vulcanus.mcp.tools.text.summarize_channel_topics import SummarizeChannelTopics, SummarizeChannelTopicsArgs


def test_classify_topics():
    tool = ClassifyTopics()
    tool.setup()
    result = tool.run(ClassifyTopicsArgs(text="How to cook a delicious pasta dinner", top_k=3, threshold=0))
    assert len(result.topics) == 3
    assert all(0 <= topic.score <= 1 and topic.slug and topic.name for topic in result.topics)
    assert result.topics[0].score >= result.topics[-1].score
    executed = asyncio.run(tool.execute({"text": "A recipe for pasta", "english_only": True, "top_k": 1}))
    assert len(executed.topics) == 1
    assert "text" in tool.definition.input_schema["properties"]


def test_summarize_channel_topics():
    tool = SummarizeChannelTopics()
    tool.setup()
    posts = ["A delicious pasta recipe", "How to cook pasta", "Italian dinner recipes"]
    result = tool.run(SummarizeChannelTopicsArgs(posts=posts))
    assert result.topics
    assert all(0.05 <= topic.share <= 1 and topic.name and topic.post_count <= len(posts) for topic in result.topics)
    assert result.topics[0].share >= result.topics[-1].share
    executed = asyncio.run(tool.execute({"posts": posts[:2]}))
    assert executed.topics == []
    assert "posts" in tool.definition.input_schema["properties"]
    with pytest.raises(ValidationError):
        asyncio.run(tool.execute({"posts": posts, "timestamps_millis": [0]}))


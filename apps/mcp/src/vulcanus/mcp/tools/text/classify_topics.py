from functools import cache

from pydantic import BaseModel, Field

from vulcanus.mcp.local import Tool
from vulcanus.models.gist.main import Gist, Topic


@cache
def gist(english_only: bool = False) -> Gist:
    return Gist.load(variant="english" if english_only else "multilingual")


class ClassifyTopicsArgs(BaseModel):
    text: str = Field(description="Short text or title to classify; short titles work best.")
    top_k: int = Field(3, ge=1, le=36, description="Maximum number of topics to return, from 1 to 36.")
    threshold: float | None = Field(None, ge=0, le=1, description="Minimum score from 0 to 1; None uses the model threshold. The best topic is always returned.")
    english_only: bool = Field(False, description="Use the smaller English-only model; non-Latin text degrades to noise.")


class TopicResult(BaseModel):
    slug: str = Field(description="Topic identifier from the fixed taxonomy.")
    name: str = Field(description="Human-readable topic name.")
    score: float = Field(description="Independent topic probability from 0 to 1, not a share.")


class ClassifyTopicsResult(BaseModel):
    topics: list[TopicResult] = Field(description="Matching topics, best score first.")


class ClassifyTopics(Tool[ClassifyTopicsArgs, ClassifyTopicsResult]):
    name = "classify_topics"
    description = "Classify a short text into a fixed taxonomy of 36 topics, returning names, slugs and scores. For many posts describing a channel, use summarize_channel_topics instead."

    def run(self, args: ClassifyTopicsArgs) -> ClassifyTopicsResult:
        model = gist(args.english_only)  # each variant loads on its first use: an agent that never asks for English never pays for it
        topics: list[Topic] = model.classify(args.text, top_k=args.top_k, threshold=args.threshold)
        return ClassifyTopicsResult(topics=[TopicResult(**topic.model_dump()) for topic in topics])

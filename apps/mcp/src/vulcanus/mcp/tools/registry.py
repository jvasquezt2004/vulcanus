from typing import Any

from mcp_toolkit import Tool
from vulcanus.mcp.tools.audio.detect_language import DetectLanguage
from vulcanus.mcp.tools.audio.enhance_speech import EnhanceSpeech
from vulcanus.mcp.tools.audio.find_filler_sounds import FindFillerSounds
from vulcanus.mcp.tools.audio.identify_speakers import IdentifySpeakers
from vulcanus.mcp.tools.audio.transcribe_audio import TranscribeAudio
from vulcanus.mcp.tools.audio.word_timestamps import GetWordTimestamps
from vulcanus.mcp.tools.image.analyze_photo import AnalyzePhoto
from vulcanus.mcp.tools.image.check_image_safety import CheckImageSafety
from vulcanus.mcp.tools.image.find_duplicate_photos import FindDuplicatePhotos
from vulcanus.mcp.tools.image.suggest_photo_crop import SuggestPhotoCrop
from vulcanus.mcp.tools.image_video.create_video_clips import CreateVideoClips
from vulcanus.mcp.tools.text.classify_topics import ClassifyTopics
from vulcanus.mcp.tools.text.detect_text_language import DetectTextLanguage
from vulcanus.mcp.tools.text.detect_toxic_content import DetectToxicContent
from vulcanus.mcp.tools.text.redact_personal_data import RedactPersonalData
from vulcanus.mcp.tools.text.restore_personal_data import RestorePersonalData
from vulcanus.mcp.tools.text.suggest_emoji import SuggestEmoji
from vulcanus.mcp.tools.text.summarize_channel_topics import SummarizeChannelTopics

LOCAL_TOOLS: list[Tool[Any, Any]] = [
    # audio
    TranscribeAudio(), GetWordTimestamps(), DetectLanguage(), IdentifySpeakers(), FindFillerSounds(), EnhanceSpeech(),
    # text
    DetectTextLanguage(), DetectToxicContent(), RedactPersonalData(), RestorePersonalData(), SuggestEmoji(),
    ClassifyTopics(), SummarizeChannelTopics(),
    # image
    AnalyzePhoto(), FindDuplicatePhotos(), SuggestPhotoCrop(), CheckImageSafety(),
    # image and video
    CreateVideoClips(),
]

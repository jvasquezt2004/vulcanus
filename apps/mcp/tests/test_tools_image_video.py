import asyncio
import json
from pathlib import Path
import shutil
import subprocess

import pytest
from pydantic import ValidationError

from vulcanus.mcp.tools.image_video.create_video_clips import CreateVideoClips, CreateVideoClipsArgs
from vulcanus.mcp.tools.image_video.shared import Sentence, clip_times, sentences_from_words
from vulcanus.models.clips.pipeline import Clip
from vulcanus.models.voz.results import Word


FIXTURE = Path(__file__).parent / "fixtures/speech/librispeech-6930-75918-0004.flac"
requires_ffmpeg = pytest.mark.skipif(not shutil.which("ffmpeg") or not shutil.which("ffprobe"), reason="ffmpeg and ffprobe required")


def word(text, start, end):
    return Word(text=text, start=start, end=end)


def test_sentence_boundaries():
    words = [word("Dr.", 0, .2), word("Smith", .2, .4), word("left.", .4, .6), word("Why?", .7, .9), word("Yes！", 1, 1.2), word("Next", 2.5, 2.7), word("thing…", 2.8, 3)]
    assert [s.text for s in sentences_from_words(words)] == ["Dr. Smith left.", "Why?", "Yes！", "Next thing…"]
    assert sentences_from_words([]) == []
    long = [word("word", i * .1, i * .1 + .09) for i in range(31)]
    assert [len(s.text.split()) for s in sentences_from_words(long)] == [30, 1]
    assert len(sentences_from_words([word("a", 0, .1), word("b", 15, 15.1)])) == 2


def test_padding_clamps_and_does_not_overlap_in_rank_order():
    sentences = [Sentence("a", .1, 1), Sentence("b", 1.2, 2), Sentence("c", 4, 4.9)]
    clips = [Clip(id=0, sentence_ids=[2], text="c", score=1, percentile=1, estimated_duration_sec=1), Clip(id=1, sentence_ids=[0], text="a", score=0, percentile=0, estimated_duration_sec=1), Clip(id=2, sentence_ids=[1], text="b", score=0, percentile=0, estimated_duration_sec=1)]
    assert clip_times(clips, sentences, 5, .5) == [(3.5, 5), (0, 1.1), (1.1, 2.5)]


@requires_ffmpeg
def test_real_models_video_audio_and_execute(tmp_path):
    source = FIXTURE.resolve()
    video = tmp_path / "talk.mp4"
    subprocess.run(["ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "color=size=160x120:rate=10", "-stream_loop", "2", "-i", str(source), "-shortest", "-c:v", "libx264", "-c:a", "aac", str(video)], check=True)
    tool = CreateVideoClips()
    with pytest.raises(ValidationError):
        asyncio.run(tool.execute({"media_file": "relative.mp4"}))
    result = asyncio.run(tool.execute({"media_file": str(video), "out": str(tmp_path / "video"), "limit": 1}))
    assert result.clip_count == 1
    output = result.clips[0]
    info = json.loads(subprocess.check_output(["ffprobe", "-v", "error", "-show_entries", "format=duration:stream=codec_type", "-of", "json", str(output.file)]))
    duration = float(info["format"]["duration"])
    source_duration = float(json.loads(subprocess.check_output(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "json", str(video)]))["format"]["duration"])
    assert abs(duration - output.duration) < .25
    assert 0 <= output.start < output.end <= source_duration
    assert any(stream["codec_type"] == "video" for stream in info["streams"])
    assert json.loads(result.index_file.read_text())[0]["text"] == output.text
    audio = tmp_path / "loop.flac"
    subprocess.run(["ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-stream_loop", "2", "-i", str(source), str(audio)], check=True)
    audio_result = tool.run(CreateVideoClipsArgs(media_file=audio, out=tmp_path / "audio", limit=1))
    assert audio_result.clip_count == 1
    audio_info = json.loads(subprocess.check_output(["ffprobe", "-v", "error", "-show_entries", "format=duration:stream=codec_type", "-of", "json", str(audio_result.clips[0].file)]))
    assert all(s["codec_type"] != "video" for s in audio_info["streams"])
    assert abs(float(audio_info["format"]["duration"]) - audio_result.clips[0].duration) < .25
    copied = tool.run(CreateVideoClipsArgs(media_file=video, out=tmp_path / "copy", limit=1, precise=False))
    assert copied.clips[0].file.is_file()
    short = tool.run(CreateVideoClipsArgs(media_file=source, out=tmp_path / "short", limit=1))
    assert short.clip_count == 0
    assert not (tmp_path / "short").exists()

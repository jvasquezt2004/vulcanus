import asyncio
import json
from pathlib import Path

import pytest
from pydantic import ValidationError

from vulcanus.mcp.tools.audio.find_filler_sounds import FindFillerSounds, FindFillerSoundsArgs
from vulcanus.mcp.tools.audio.identify_speakers import IdentifySpeakers, IdentifySpeakersArgs


AUDIO = Path(__file__).parent / "fixtures/speech/librispeech-6930-75918-0004.flac"


def test_identify_speakers(tmp_path):
    tool = IdentifySpeakers()
    assert tool.definition.input_schema["properties"]["min_speaker_share"]["default"] == 0.05
    result = asyncio.run(tool.execute({"audio_file": str(AUDIO), "out": str(tmp_path / "execute")}))
    assert 10 < result.duration < 15
    assert result.speaker_count == 0  # This short single-voice fixture produces no turns.
    assert result.speaker_count == len(result.speakers)
    turns = json.loads(result.turns_file.read_text())
    assert all(set(turn) == {"speaker", "start", "end"} and 0 <= turn["start"] < turn["end"] <= result.duration for turn in turns)
    direct = tool.run(IdentifySpeakersArgs(audio_file=AUDIO, min_speaker_share=0, out=tmp_path / "direct"))
    assert direct.duration == pytest.approx(result.duration)
    assert direct.speaker_count >= result.speaker_count
    direct_turns = json.loads(direct.turns_file.read_text())
    for speaker in direct.speakers:
        seconds = sum(t["end"] - t["start"] for t in direct_turns if t["speaker"] == speaker.speaker)
        assert speaker.speaking_seconds == pytest.approx(seconds)
        assert speaker.share == pytest.approx(seconds / direct.duration)
    with pytest.raises(ValidationError):
        asyncio.run(tool.execute({"audio_file": str(AUDIO), "min_speaker_share": 2}))


def test_find_filler_sounds(tmp_path):
    tool = FindFillerSounds()
    assert tool.definition.input_schema["properties"]["bias"]["enum"] == ["recall", "balanced", "precision"]
    result = asyncio.run(tool.execute({"audio_file": str(AUDIO), "bias": "balanced", "out": str(tmp_path / "execute")}))
    assert 10 < result.duration < 15
    assert result.count == 0  # Clean reading fixture, as checked in the model documentation.
    assert json.loads(result.fillers_file.read_text()) == []
    assert result.first_fillers == []
    assert result.fillers_per_minute == 0
    direct = tool.run(FindFillerSoundsArgs(audio_file=AUDIO, bias="precision", out=tmp_path / "direct"))
    assert direct.duration == pytest.approx(result.duration)
    assert direct.count == 0
    assert json.loads(direct.fillers_file.read_text()) == []
    with pytest.raises(ValidationError):
        asyncio.run(tool.execute({"audio_file": str(AUDIO), "bias": "other"}))

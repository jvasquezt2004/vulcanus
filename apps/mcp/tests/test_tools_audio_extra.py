import asyncio
import json
from pathlib import Path

import pytest
import soundfile as sf
from pydantic import ValidationError

from vulcanus.mcp.tools.audio.enhance_speech import EnhanceSpeech, EnhanceSpeechArgs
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


def test_enhance_speech(tmp_path):
    tool = EnhanceSpeech()
    properties = tool.definition.input_schema["properties"]
    assert properties["style"]["enum"] == ["studio", "natural"]
    assert properties["loudness"]["enum"] == ["podcast", "streaming", "broadcast", "off"]
    result = asyncio.run(tool.execute({"audio_file": str(AUDIO), "out": str(tmp_path / "execute")}))
    assert result.enhanced_file == tmp_path / "execute_enhanced.wav"
    info = sf.info(str(result.enhanced_file))
    assert (info.samplerate, info.channels) == (48_000, 1)
    assert info.duration == pytest.approx(result.duration)
    assert 10 < result.duration < 15 and result.style == "studio"
    assert result.output_loudness_lufs == pytest.approx(-19.0, abs=0.5)  # the podcast target
    assert result.true_peak_dbfs <= -1.4
    assert result.input_loudness_lufs < result.output_loudness_lufs  # the recording was quieter than the target
    streaming = tool.run(EnhanceSpeechArgs(audio_file=AUDIO, style="natural", loudness="streaming", out=tmp_path / "direct"))
    # This recording is quiet: -14 LUFS would take more than the 9 dB the gain is capped at, so it ends below the target,
    # by the cap less whatever the limiter takes off the peaks.
    assert streaming.style == "natural" and streaming.output_loudness_lufs < -14
    assert streaming.input_loudness_lufs + 9 - 1.5 < streaming.output_loudness_lufs <= streaming.input_loudness_lufs + 9 + 0.1
    untouched = tool.run(EnhanceSpeechArgs(audio_file=AUDIO, loudness="off", strength=0.5, out=tmp_path / "off"))
    assert untouched.input_loudness_lufs is None
    default = EnhanceSpeechArgs(audio_file=AUDIO)
    assert default.out is None and (default.style, default.loudness, default.strength) == ("studio", "podcast", 1.0)
    for bad in ({"strength": 2}, {"loudness": "loud"}, {"style": "other"}):
        with pytest.raises(ValidationError):
            asyncio.run(tool.execute({"audio_file": str(AUDIO), **bad}))

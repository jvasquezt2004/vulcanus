"""Models that listen, run on one real recording.

The clip is LibriSpeech utterance 6930-75918-0004 (CC BY 4.0, see fixtures/speech/SOURCE.md): 11 seconds of
one person reading. Its reference transcript is the .txt next to it.
"""

import re
from pathlib import Path

import numpy as np
import pytest
import soundfile as sf
import soxr

from vulcanus.models.align.main import Align, WordTiming
from vulcanus.models.ear.main import Ear
from vulcanus.models.uhm.main import Uhm
from vulcanus.models.voz.main import Voz
from vulcanus.models.who.main import Who

FIXTURES = Path(__file__).parent / "fixtures" / "speech"
AUDIO = FIXTURES / "librispeech-6930-75918-0004.flac"
REFERENCE = (FIXTURES / "librispeech-6930-75918-0004.txt").read_text().strip()


def words(text: str) -> list[str]:
    return re.sub(r"[^a-z' ]", "", text.lower().replace("-", " ")).split()


def word_error_rate(reference: list[str], hypothesis: list[str]) -> float:
    """Word-level edit distance divided by the reference length."""
    previous = list(range(len(hypothesis) + 1))
    for i, r in enumerate(reference, 1):
        current = [i]
        for j, h in enumerate(hypothesis, 1):
            current.append(min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (r != h)))
        previous = current
    return previous[-1] / len(reference)


@pytest.fixture(scope="module")
def transcript():
    return Voz.load().transcribe(AUDIO)


def test_voz_transcribes_the_recording_with_few_errors(transcript):
    # the quantized model hears "opened for them" for "opened before them": one word in 31, the same as the
    # reference Parakeet runner on these weights
    assert word_error_rate(words(REFERENCE), words(transcript.text)) <= 0.05


def test_voz_word_times_are_ordered_and_inside_the_recording(transcript):
    assert transcript.duration == pytest.approx(11.06, abs=0.05)
    assert 0.1 < transcript.words[0].start < 0.6 and transcript.words[0].text == "She"
    for word in transcript.words:
        assert 0 <= word.start < word.end <= transcript.duration + 0.1
    starts = [w.start for w in transcript.words]
    assert starts == sorted(starts)


def test_voz_gives_the_same_words_at_another_sample_rate():
    samples, rate = sf.read(AUDIO, dtype="float32")
    resampled = soxr.resample(samples, rate, 44_100)
    heard = Voz.load().transcribe(resampled, sample_rate=44_100)
    assert word_error_rate(words(REFERENCE), words(heard.text)) <= 0.05


def test_ear_hears_english():
    detection = Ear.load().identify(AUDIO)
    assert detection.language == "en" and detection.reliable


def test_uhm_finds_no_fillers_in_clean_reading():
    result = Uhm.load().detect(AUDIO)
    assert result.fillers == [] and result.duration == pytest.approx(11.06, abs=0.05)


def test_align_moves_words_without_reordering_them(transcript):
    rough = [WordTiming(text=w.text, start=w.start, end=w.end) for w in transcript.words]
    refined = Align.load().refine(rough, AUDIO, language="en")
    assert len(refined) == len(rough) and sum(w.refined for w in refined) >= 0.9 * len(rough)
    assert all(w.start < w.end for w in refined)
    assert max(max(abs(a.start - b.start), abs(a.end - b.end)) for a, b in zip(refined, rough)) < 0.5  # seconds
    assert [w.text for w in refined] == [w.text for w in rough]


def test_who_finds_one_voice_or_none():
    # the official SDK finds no speaker at all in this clip: the model is built for conversations
    assert Who.load().diarize(AUDIO).speaker_count <= 1

import math
import re
from pathlib import Path

import numpy as np
import pytest
import soundfile as sf

from vulcanus.models.clear import dsp, mastering
from vulcanus.models.clear.main import Clear

AUDIO = Path(__file__).parent / "fixtures/speech/librispeech-6930-75918-0004.flac"
SR = dsp.SAMPLE_RATE


def tone(seconds: float, amplitude: float = 0.1, frequency: float = 220.0) -> np.ndarray:
    t = np.arange(int(seconds * SR)) / SR
    return (amplitude * np.sin(2 * np.pi * frequency * t)).astype(np.float32)


# --- front end -------------------------------------------------------------------------------------------------------


def test_erb_bands_cover_every_bin():
    assert sum(dsp.ERB_WIDTHS) == dsp.N_FREQ and len(dsp.ERB_WIDTHS) == dsp.N_ERB


def test_padding_puts_the_signal_after_the_analysis_delay_and_cleans_non_finite_samples():
    padded = dsp.pad_input(np.array([1.0, np.nan, np.inf, -np.inf, 0.5], dtype=np.float32))
    lead = dsp.FFT_SIZE - dsp.HOP
    assert np.all(padded[:lead] == 0)
    assert list(padded[lead : lead + 5]) == [1.0, 0.0, 0.0, 0.0, 0.5]
    assert (len(padded) - dsp.FFT_SIZE) % dsp.HOP == 0  # a whole number of frames


def test_stft_then_inverse_returns_the_signal():
    rng = np.random.default_rng(0)
    x = (rng.standard_normal(SR) * 0.1).astype(np.float32)
    padded = dsp.pad_input(x)
    frames = dsp.frame_count(padded)
    out = np.zeros(dsp.synthesis_length(frames), dtype=np.float32)
    dsp.istft_add(out, dsp.stft(padded, 0, frames), 0)
    lead = dsp.FFT_SIZE - dsp.HOP
    assert np.abs(out[lead : lead + len(x)] - x).max() < 1e-5


def test_features_do_not_depend_on_how_the_signal_is_cut_into_blocks():
    rng = np.random.default_rng(1)
    padded = dsp.pad_input((rng.standard_normal(2 * SR) * 0.1).astype(np.float32))
    spectrum = dsp.stft(padded, 0, dsp.frame_count(padded))[:200]
    whole, pieces = dsp.Features(), dsp.Features()
    erb_a, df_a = whole(spectrum)
    parts = [pieces(spectrum[i : i + 7]) for i in range(0, 200, 7)]
    assert np.allclose(erb_a, np.concatenate([p[0] for p in parts]), atol=1e-6)
    assert np.allclose(df_a, np.concatenate([p[1] for p in parts]), atol=1e-6)


def test_features_follow_the_reference_recursion_frame_by_frame():
    # The model's training code, written the obvious way: one frame at a time.
    rng = np.random.default_rng(2)
    padded = dsp.pad_input((rng.standard_normal(SR) * 0.1).astype(np.float32))
    spectrum = dsp.stft(padded, 0, dsp.frame_count(padded))
    erb, df = dsp.Features()(spectrum[:60])
    erb_state, df_state, alpha = np.linspace(-60, -90, 32), np.linspace(1e-3, 1e-4, 96), 0.99
    for t in range(60):
        power = np.abs(spectrum[t].astype(np.complex128)) ** 2
        bands = [power[a : a + w].mean() for a, w in zip(np.cumsum((0, *dsp.ERB_WIDTHS[:-1])), dsp.ERB_WIDTHS)]
        db = 10 * np.log10(np.array(bands) + 1e-10)
        erb_state = db * (1 - alpha) + erb_state * alpha
        assert np.allclose(erb[t], (db - erb_state) / 40, atol=1e-5)
        df_state = np.abs(spectrum[t, :96]) * (1 - alpha) + df_state * alpha
        assert np.allclose(df[t], spectrum[t, :96] / np.sqrt(df_state), rtol=1e-4, atol=1e-5)


def test_a_block_longer_than_the_matrix_is_refused():
    with pytest.raises(ValueError):
        dsp.Features()(np.zeros((dsp.Features.MAX_BLOCK + 1, dsp.N_FREQ), dtype=np.complex64))


# --- mastering -------------------------------------------------------------------------------------------------------


def reference_lufs(x: np.ndarray) -> float | None:
    """BS.1770-4 the textbook way: filter sample by sample, cut 400 ms blocks every 100 ms, gate twice."""

    def biquad(signal, b, a):
        out, x1, x2, y1, y2 = [], 0.0, 0.0, 0.0, 0.0
        for xn in signal.tolist():
            yn = b[0] * xn + b[1] * x1 + b[2] * x2 - a[0] * y1 - a[1] * y2
            x2, x1, y2, y1 = x1, xn, y1, yn
            out.append(yn)
        return np.array(out)

    weighted = biquad(biquad(x.astype(np.float64), mastering._SHELF_B, mastering._SHELF_A), mastering._HIGHPASS_B, mastering._HIGHPASS_A)
    block, step = 19200, 4800
    mean_square = np.array([np.mean(weighted[s : s + block] ** 2) for s in range(0, len(weighted) - block + 1, step)])
    if not len(mean_square):
        return None
    loud = -0.691 + 10 * np.log10(mean_square + 1e-12)

    def gated(threshold):
        kept = mean_square[loud > threshold]
        return -0.691 + 10 * math.log10(kept.mean() + 1e-12) if len(kept) else None

    first = gated(-70)
    return None if first is None else (gated(first - 10) or first)


def test_loudness_matches_the_textbook_measurement():
    rng = np.random.default_rng(3)
    x = tone(3, 0.2) * (0.5 + 0.5 * np.sin(2 * np.pi * 0.7 * np.arange(3 * SR) / SR)).astype(np.float32)
    x += (rng.standard_normal(len(x)) * 0.01).astype(np.float32)
    assert mastering.integrated_lufs(x) == pytest.approx(reference_lufs(x), abs=1e-4)


def test_loudness_of_a_full_scale_sine_is_the_standard_value():
    # BS.1770 calibration: a 997 Hz sine at 0 dBFS peak reads -3.01 LUFS on one channel (and -6.02 at -3.01 dBFS).
    x = tone(5, 1.0, 997.0)
    assert mastering.integrated_lufs(x) == pytest.approx(-3.01, abs=0.05)


def test_loudness_does_not_depend_on_how_the_filter_is_chunked(monkeypatch):
    rng = np.random.default_rng(4)
    x = (rng.standard_normal(SR * 3) * 0.05).astype(np.float32)
    whole = mastering.integrated_lufs(x)
    monkeypatch.setattr(mastering, "_CHUNK", mastering._SUBBLOCK * 3)  # many small pieces, seams every 300 ms
    assert mastering.integrated_lufs(x) == pytest.approx(whole, abs=1e-6)


def test_silence_and_very_short_sounds_have_no_loudness():
    assert mastering.integrated_lufs(np.zeros(SR, dtype=np.float32)) is None
    assert mastering.integrated_lufs(tone(0.3)) is None


def test_true_peak_looks_between_samples():
    assert mastering.true_peak_dbfs(np.zeros(10, dtype=np.float32)) == float("-inf")
    assert mastering.true_peak_dbfs(np.array([0.0, 1.0, 0.0], dtype=np.float32)) == pytest.approx(0.0)
    # Two equal neighbours: the reconstruction between them peaks at the same value, a lone sample's neighbours at 3/4.
    assert mastering.true_peak_dbfs(np.array([0.5, 0.5], dtype=np.float32)) == pytest.approx(20 * math.log10(0.5))


def reference_limiter(x: np.ndarray, ceiling_db: float) -> np.ndarray:
    """The limiter written one sample at a time, with the look-ahead window re-scanned at every step."""
    ceiling, lookahead = 10 ** (ceiling_db / 20), int(0.005 * SR)
    release, env, out = math.exp(-1 / (SR * 0.05)), 1.0, np.zeros_like(x)
    magnitude = np.abs(x).astype(np.float64)
    for i in range(len(x)):
        ahead = float(magnitude[i : i + lookahead + 1].max())
        if ahead > ceiling:
            env = min(env, ceiling / ahead)
        out[i] = x[i] * env
        env = 1 - (1 - env) * release
    return out


def test_limiter_matches_the_sample_by_sample_definition():
    rng = np.random.default_rng(5)
    x = tone(5, 0.2) + (rng.standard_normal(5 * SR) * 0.02).astype(np.float32)
    x[30000], x[30001:30050] = 0.99, 0.95  # a burst
    x[149990], x[150000] = 0.9, -1.0  # two peaks close together
    x[200000:200010] = 0.97
    x[-3:] = 0.99  # at the very end, where there is nothing left to look ahead at
    assert np.array_equal(mastering.limit(x, -1.5), reference_limiter(x, -1.5))


def test_limiter_holds_the_ceiling_and_leaves_quiet_audio_alone():
    x = tone(2, 1.0)
    limited = mastering.limit(x, -1.5)
    assert np.abs(limited).max() <= 10 ** (-1.5 / 20) + 1e-6
    quiet = tone(2, 0.3)
    assert np.array_equal(mastering.limit(quiet, -1.5), quiet)


def test_loud_speech_lands_on_the_target_and_quiet_speech_is_not_pushed_through_the_gain_cap():
    x = tone(4, 0.02)
    loud, measured = mastering.master(x, target_lufs=-19.0, max_gain_db=9.0, ceiling_dbtp=-1.5)
    assert measured is not None and measured < -30
    assert mastering.integrated_lufs(loud) == pytest.approx(measured + 9.0, abs=0.05)  # capped: ends under the -19 target
    normal, measured = mastering.master(tone(4, 0.2), target_lufs=-19.0, max_gain_db=9.0, ceiling_dbtp=-1.5)
    assert mastering.integrated_lufs(normal) == pytest.approx(-19.0, abs=0.05)


def test_mastering_never_amplifies_silence():
    silence = np.zeros(SR, dtype=np.float32)
    out, measured = mastering.master(silence, target_lufs=-19.0, max_gain_db=9.0, ceiling_dbtp=-1.5)
    assert measured is None and np.array_equal(out, silence)


# --- the model -------------------------------------------------------------------------------------------------------


def test_the_weights_are_pinned_to_the_release_the_code_was_ported_from():
    assert re.fullmatch(r"[0-9a-f]{40}", Clear.revision)


def test_files_name_one_graph_per_variant_and_reject_others():
    assert Clear.files() == ["clear-studio.onnx"] and Clear.files(variant="natural") == ["clear-natural.onnx"]
    with pytest.raises(ValueError, match="variant"):
        Clear.files(variant="loud")


@pytest.fixture(scope="module")
def clear() -> Clear:
    return Clear.load()


def sdk_parity_input() -> np.ndarray:
    """The Clear SDK's cross-runtime test signal: a 120 Hz harmonic stack under a 4 Hz envelope, 2 s at 48 kHz."""
    t = np.arange(96_000) / SR
    harmonics = sum(np.sin(2 * np.pi * 120 * k * t) / k for k in range(1, 13))
    return (0.25 * 0.5 * (1 + np.sin(2 * np.pi * 4 * t)) * harmonics).astype(np.float32)


def test_matches_the_sdks_published_reference_values(clear):
    # The SDK's fixture (Tests/Fixtures/clear-parity.json) is produced on Apple. Its own Linux run differs from it by
    # 0.44 dB loudness and 0.56 dB true peak, and asserts agreement within 1.5 dB; this port differs by the same amounts.
    result = clear.enhance(sdk_parity_input(), sample_rate=SR)
    assert result.input_lufs == pytest.approx(-27.1526, abs=1.5)
    assert result.true_peak_dbfs == pytest.approx(-2.0598, abs=1.5)


def test_enhances_speech_to_the_target_loudness(clear):
    result = clear.enhance(AUDIO)
    original = sf.info(str(AUDIO))
    assert result.sample_rate == SR and result.samples.ndim == 1
    assert result.duration == pytest.approx(original.duration, abs=1e-3)
    assert len(result.samples) == round(original.duration * SR)
    assert result.output_lufs == pytest.approx(-19.0, abs=0.5)
    assert result.true_peak_dbfs <= -1.5 + 0.01
    assert np.isfinite(result.samples).all()


def test_the_model_removes_noise_that_comes_before_the_speech(clear):
    speech = sf.read(str(AUDIO), dtype="float32")[0]
    speech = speech if speech.ndim == 1 else speech.mean(axis=1)
    rate = sf.info(str(AUDIO)).samplerate
    rng = np.random.default_rng(6)
    noise = (rng.standard_normal(3 * rate) * 0.03).astype(np.float32)
    noisy = np.concatenate([noise, speech + (rng.standard_normal(len(speech)) * 0.03).astype(np.float32)])
    result = clear.enhance(noisy, sample_rate=rate, loudness=None)
    before = np.sqrt(np.mean(noise**2))
    after = np.sqrt(np.mean(result.samples[SR // 2 : 3 * SR - SR // 2] ** 2))  # inside the noise-only part, away from the seams
    assert after < before / 10  # at least 20 dB quieter
    assert result.input_lufs is None  # no mastering was asked for


def test_strength_zero_returns_the_input_untouched_by_the_model(clear):
    x = sdk_parity_input()
    result = clear.enhance(x, sample_rate=SR, strength=0.0, loudness=None)
    assert np.allclose(result.samples, x, atol=1e-6)


def test_progress_counts_windows_up_to_the_total(clear):
    seen = []
    clear.enhance(AUDIO, progress=lambda done, total: seen.append((done, total)))
    total = seen[0][1]
    assert total >= 2 and [d for d, _ in seen] == list(range(1, total + 1)) and all(t == total for _, t in seen)


def test_bad_requests_are_refused(clear):
    with pytest.raises(ValueError, match="strength"):
        clear.enhance(AUDIO, strength=1.5)
    with pytest.raises(ValueError, match="no audio"):
        clear.enhance(np.zeros(0, dtype=np.float32), sample_rate=SR)
    with pytest.raises(FileNotFoundError):
        clear.enhance("missing.wav")


def test_silence_stays_silent(clear):
    result = clear.enhance(np.zeros(SR, dtype=np.float32), sample_rate=SR)
    assert np.abs(result.samples).max() < 1e-4 and result.input_lufs is None and result.output_lufs is None


def test_save_writes_the_audio_in_the_format_of_the_extension(clear, tmp_path):
    result = clear.enhance(AUDIO)
    wav = result.save(tmp_path / "out" / "clean.wav")
    info = sf.info(str(wav))
    assert (info.samplerate, info.channels, info.subtype) == (SR, 1, "PCM_16")
    assert sf.info(str(result.save(tmp_path / "clean.flac"))).format == "FLAC"
    assert np.abs(sf.read(str(wav), dtype="float32")[0] - result.samples).max() < 1e-4  # 16-bit rounding only

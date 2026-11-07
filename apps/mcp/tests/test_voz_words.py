from vulcanus.models.voz.main import group_words


def test_pieces_merge_into_words_with_frame_times():
    words = group_words([("▁He", 4), ("▁h", 6), ("op", 8), ("ed", 10), ("▁there", 12)])
    assert [w.text for w in words] == ["He", "hoped", "there"]
    assert words[1].start == 6 * 0.08
    assert words[0].end <= words[1].start


def test_special_tokens_and_offset():
    words = group_words([("<|pnc|>", 0), ("▁Hi", 1)], offset=10.0)
    assert [w.text for w in words] == ["Hi"]
    assert words[0].start == 10.0 + 0.08

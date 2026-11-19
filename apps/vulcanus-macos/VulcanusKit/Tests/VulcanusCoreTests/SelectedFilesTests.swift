import Testing
import VulcanusCore

@Suite struct SelectedFilesTests {
    @Test func composesAndSplitsBackExactly() {
        let prompt = SelectedFiles.compose("Transcribe these audios", paths: ["recordings/take 1.wav", "b.wav"])
        #expect(prompt == "Transcribe these audios\n\n\(SelectedFiles.marker)\n- recordings/take 1.wav\n- b.wav")
        let (text, paths) = SelectedFiles.split(prompt)
        #expect(text == "Transcribe these audios")
        #expect(paths == ["recordings/take 1.wav", "b.wav"])
    }

    @Test func messagesWithoutSelectionAreUntouched() {
        #expect(SelectedFiles.compose("Hello", paths: []) == "Hello")
        let (text, paths) = SelectedFiles.split("Hello\n\nworld")
        #expect(text == "Hello\n\nworld" && paths.isEmpty)
    }
}

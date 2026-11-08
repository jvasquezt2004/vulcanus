# Native audio/video playback for Vulcanus

Research: 2026-11-08. Goal: replace browser-codec-dependent playback with a native Rust-controlled backend on Linux (including Arch/Wayland), macOS and Windows. This is research, not an implemented player migration.

## Recommendation

Use **libmpv through `libmpv2`**, retain React controls, and present video using libmpv's **render API** in an application-owned native surface. mpv recommends libmpv for embedding and recommends its render API over foreign-window embedding. The engine provides playback, seeking, properties/events and A/V synchronization rather than just decoding frames. [mpv embedding documentation](https://mpv.io/manual/stable/#embedding-into-other-programs-libmpv), [official integration examples](https://github.com/mpv-player/mpv-examples/tree/master/libmpv).

This removes WebKit/GStreamer from the media decoding path; it does not make codecs, native audio/graphics interfaces, rendering integration or release packaging disappear. A cross-platform engine is not an already-proven cross-platform Tauri widget.

## Existing integration

- `apps/vulcanus-ui/src/mainview/components/board/viewer.tsx`: browser `<video>` plus an `<audio>` player with play/pause, progress, seek and speed controls.
- `apps/vulcanus-ui/src/mainview/components/board/clipping.tsx`: browser video thumbnails and audio cards, including coordination to pause the previous card.
- `apps/vulcanus-ui/src-tauri/src/lib.rs`: media capability reporting checks GStreamer on Linux; no native player API currently exists.
- Migrating only the full-screen viewer would leave board audio/thumbnails dependent on browser codecs. Preserve both surfaces and their lifecycle behavior.

## Libraries compared

Versions below are research snapshots, not a proposed compatible dependency set.

| Option | What it supplies | Fit for this app |
|---|---|---|
| [`libmpv2` 7.0.1](https://crates.io/crates/libmpv2) | Rust bindings to libmpv's complete audio/video engine; OpenGL render API wrapper | Recommended engine. Native libmpv/FFmpeg runtime and Tauri renderer still app-owned. |
| [Rodio 0.23](https://docs.rs/rodio/0.23.0/rodio/) + [Symphonia](https://github.com/pdeljanov/Symphonia) / [CPAL](https://github.com/RustAudio/cpal) | Rust audio decoding and OS audio output | Good audio-only alternative, not a video player. MP4 container support in Symphonia does not mean H.264 video decoding. |
| [`video-rs` 0.12](https://docs.rs/video-rs/0.12.0/video_rs/) / [`ffmpeg-next`](https://github.com/zmwangx/rust-ffmpeg) | Native FFmpeg demux/decode/encode building blocks | Not complete playback: application must supply device output, video presentation and A/V scheduling. Does not remove FFmpeg dependencies. |
| [`ff-preview` 0.18.4](https://docs.rs/ff-preview/0.18.4/ff_preview/) | FFmpeg-backed playback timing, seeking, PCM pull and frame sinks | More orchestration than video-rs, but application must attach audio output and a renderer. Published native prerequisites specify FFmpeg 7/8, unlike this Arch host's FFmpeg 9. [Native prerequisites](https://docs.rs/crate/ff-sys/0.18.4). |
| [OxideAV / oxideplay](https://github.com/OxideAV/oxideav-workspace) | Rust codec implementations and a reference player executable | Interesting pure-Rust direction, not an established drop-in embedding choice. `oxideplay` is unpublished as a library; current H.264 capability descriptions conflict across upstream documentation. Requires independent compatibility/performance evaluation. |

No reviewed candidate establishes a mature, ready-to-embed, pure-Rust replacement supplying broad codecs, audio devices, video presentation and A/V synchronization together. This is a scoped research result, not proof that no such project exists.

## Tauri and native Wayland: decisive constraint

Do not use X11 `wid` embedding as the native Wayland solution. [`tauri-plugin-libmpv` source](https://github.com/nini22P/tauri-plugin-libmpv/blob/main/src/utils.rs) explicitly rejects Wayland handles. Its [README](https://github.com/nini22P/tauri-plugin-libmpv) labels Linux embedding non-working/experimental and macOS untested. [`tauri-plugin-mpv`](https://github.com/nini22P/tauri-plugin-mpv) launches an external mpv process using the same embedding approach; it is not an in-process native library replacement.

[`tauri-plugin-video` / Air](https://github.com/get-air/tauri-video-plugin) has a useful actual Linux render-API implementation: GTK overlay plus `GtkGLArea`, libmpv rendering into the current GL framebuffer, and React/DOM-anchor composition. However, inspected published 0.3.0 uses GStreamer on Windows and does not implement macOS; main's 0.4.0 documentation is not equivalent to the published release. Its singleton native player also is not a drop-in multi-card replacement. [Published Linux source](https://github.com/get-air/tauri-video-plugin/blob/6e9bb47934eb82a420d85ebfe9258996d1b4507e/src/desktop.rs), [published Windows source](https://github.com/get-air/tauri-video-plugin/blob/6e9bb47934eb82a420d85ebfe9258996d1b4507e/src/desktop/windows.rs).

Use the Linux implementation as a reference, not a claim that an inspected plugin already satisfies all three OS targets. `libmpv2`'s [render wrapper](https://github.com/kohsine/libmpv2-rs/blob/master/src/mpv/render.rs) exposes OpenGL rendering but does not create Tauri/GTK/Cocoa/WebView2 video widgets. Rendering callbacks, GL context ownership, native/webview composition and teardown require explicit integration. Avoid per-frame RGBA serialization through Tauri IPC as the default production design; upstream explains the CPU conversion cost in its [rendering guidance](https://github.com/mpv-player/mpv-examples/tree/master/libmpv#methods-of-embedding-the-video-window).

## Arch runtime evidence

A throwaway Rust executable outside the repository linked `libmpv2 = 7.0.1` with default render features disabled to this host's existing `libmpv.so.2.5.0` (mpv 0.41.0, FFmpeg runtime 9.0.2). It loaded generated PCM WAV, MP3 and H.264/AAC MP4 fixtures through `loadfile`, required audio/video reconfiguration events as applicable, and required the EOF end reason rather than an error.

Observed output:

```text
Native Rust/libmpv decode reached EOF: sample.wav; audio=true, video=false
Native Rust/libmpv decode reached EOF: sample.mp3; audio=true, video=false
Native Rust/libmpv decode reached EOF: sample.mp4; audio=true, video=true
```

`ao=null` and `vo=null` were intentional: this verifies Rust/native demux/decode/playback-to-EOF without browser or GStreamer playback, **not** audible device output, GPU rendering, Tauri embedding, seek behavior, bundled deployment, Windows or macOS. No system packages were installed. The harness and fixtures were removed after the investigation; the application was not modified.

## Distribution and licensing

Ship a pinned native runtime and its actual non-system dependency closure if users should not install codecs or mpv themselves. On Windows this means the selected DLL build and required dependencies; on macOS, dylibs/frameworks with valid install names/rpaths and signing; on Linux, compatible libmpv/FFmpeg libraries and loader paths with a controlled libc baseline. Exact dependencies vary with the selected build. `libmpv2`'s optional `build_libmpv` feature expects an externally supplied source/build tree; it is not an automatic audited cross-platform bundler. [Wrapper build requirements](https://github.com/kohsine/libmpv2-rs), [mpv build requirements](https://github.com/mpv-player/mpv#compilation), [Tauri macOS library bundling](https://v2.tauri.app/distribute/macos-application-bundle/#including-macos-frameworks).

`libmpv2` is LGPL-2.1; mpv defaults to GPLv2+ with a qualifying LGPL build option. FFmpeg licensing depends on enabled components; GPL/nonfree build choices matter, and codec patents are a separate concern. Review the exact distributed binaries and their source/relinking/notice obligations rather than assuming a Rust wrapper's license covers the entire engine. [mpv copyright/build conditions](https://github.com/mpv-player/mpv/blob/master/Copyright), [FFmpeg legal guidance](https://ffmpeg.org/legal.html).

## Integration acceptance boundary

Before replacing current playback, exercise native in-window video and audible audio on Arch/Hyprland first, including seek, speed, pause, EOF, close/source replacement, resize and HiDPI. Then qualify equivalent native surfaces and packaged clean-machine runtimes on Windows/macOS. Cover board audio coordination and native-generated thumbnails, not only the main viewer. No inspected plugin or the headless smoke above establishes these remaining behaviors.

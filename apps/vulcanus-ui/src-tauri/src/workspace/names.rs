use std::path::{Component, Path};

pub(super) fn split_name(name: &str) -> (&str, &str) {
    let lower = name.to_lowercase();
    for suffix in [".tar.gz", ".tar.bz2", ".tar.xz", ".tar.zst"] {
        if lower.ends_with(suffix) && name.len() > suffix.len() {
            return name.split_at(name.len() - suffix.len());
        }
    }
    match name.rfind('.') {
        Some(dot) if dot > 0 => name.split_at(dot),
        _ => (name, ""),
    }
}

pub(super) fn validate_name(name: &str) -> Result<(), String> {
    if name.trim().is_empty() {
        return Err("Enter a name.".into());
    }
    if name != name.trim() {
        return Err("A name can't start or end with a space.".into());
    }
    if name == "." || name == ".." {
        return Err(format!("\"{name}\" is not a valid name."));
    }
    if name.contains(['/', '\\', '\0']) {
        return Err("A name can't contain a slash.".into());
    }
    if name.len() > 255 {
        return Err("That name is too long.".into());
    }
    // Drive-relative names are prefixes on Windows even without a slash.
    // Check them portably so names accepted on Unix remain bounded on Windows.
    let drive_prefix = name.as_bytes().first().is_some_and(u8::is_ascii_alphabetic)
        && name.as_bytes().get(1) == Some(&b':');
    let mut components = Path::new(name).components();
    if drive_prefix
        || !matches!(components.next(), Some(Component::Normal(component)) if component == std::ffi::OsStr::new(name))
        || components.next().is_some()
    {
        return Err("Enter a single file or folder name.".into());
    }
    Ok(())
}

pub(super) fn free_name(dir: &Path, name: &str) -> Result<std::path::PathBuf, String> {
    validate_name(name)?;
    // symlink_metadata counts dangling links too: they must never be overwritten.
    if dir
        .join(name)
        .symlink_metadata()
        .is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound)
    {
        return Ok(dir.join(name));
    }
    let (stem, ext) = split_name(name);
    for n in 1..10_000 {
        let candidate = dir.join(format!("{stem} ({n}){ext}"));
        match candidate.symlink_metadata() {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(candidate),
            Err(e) => return Err(e.to_string()),
            Ok(_) => {}
        }
    }
    Err("Could not find a free name.".into())
}

pub(super) fn extension(name: &str) -> String {
    name.rfind('.')
        .filter(|dot| *dot > 0)
        .map(|dot| name[dot + 1..].to_lowercase())
        .unwrap_or_default()
}

pub(super) fn kind(name: &str, directory: bool) -> &'static str {
    if directory {
        return "folder";
    }
    match extension(name).as_str() {
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "avif" | "svg" | "bmp" | "ico" => "image",
        "mp3" | "wav" | "flac" | "ogg" | "oga" | "opus" | "m4a" | "aac" | "wma" | "aiff" => "audio",
        "mp4" | "webm" | "mov" | "mkv" | "m4v" | "ogv" | "avi" => "video",
        "pdf" => "pdf",
        "html" | "htm" => "html",
        "zip" | "tar" | "gz" | "tgz" | "bz2" | "tbz2" | "xz" | "txz" | "zst" | "7z" | "rar" => {
            "archive"
        }
        "txt" | "md" | "markdown" | "json" | "jsonl" | "csv" | "tsv" | "log" | "yaml" | "yml"
        | "toml" | "ini" | "xml" | "css" | "js" | "mjs" | "ts" | "tsx" | "jsx" | "py" | "rs"
        | "go" | "sh" | "sql" | "srt" | "vtt" | "env" | "lock" => "text",
        _ => "other",
    }
}

pub(super) fn mime(name: &str) -> &'static str {
    match extension(name).as_str() {
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "flac" => "audio/flac",
        "ogg" | "oga" | "opus" => "audio/ogg",
        "m4a" => "audio/mp4",
        "aac" => "audio/aac",
        "aiff" => "audio/aiff",
        "mp4" | "m4v" => "video/mp4",
        "webm" => "video/webm",
        "mov" => "video/quicktime",
        "ogv" => "video/ogg",
        "mkv" => "video/x-matroska",
        "pdf" => "application/pdf",
        "json" => "application/json",
        // HTML is served as a page, but the server sandboxes it: see `HTML_CSP` in server.rs.
        "html" | "htm" => "text/html; charset=utf-8",
        _ if kind(name, false) == "text" => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn validates_names_by_utf8_bytes_and_keeps_extensions() {
        for name in [
            "",
            " ",
            ".",
            "..",
            " lead",
            "trail ",
            "a/b",
            "a\\b",
            "a\0b",
            "C:escaped.txt",
            "c:",
            "Z:folder",
            "C:\\escaped",
            "\\\\server\\share",
        ] {
            assert!(validate_name(name).is_err(), "{name:?}");
        }
        assert!(validate_name(&"é".repeat(128)).is_err());
        assert!(validate_name(&"é".repeat(127)).is_ok());
        assert_eq!(split_name("Data.TAR.GZ"), ("Data", ".TAR.GZ"));
        assert_eq!(split_name(".env"), (".env", ""));
        assert_eq!(kind("clip.MP3", false), "audio");
        assert_eq!(kind("report.html", false), "html");
        assert_eq!(kind("index.HTM", false), "html");
        assert_eq!(mime("index.html"), "text/html; charset=utf-8");
    }
}

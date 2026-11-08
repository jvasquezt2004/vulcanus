use super::{names, Root};
use std::{
    fs::{self, File, OpenOptions},
    io::{self, Read, Seek, SeekFrom, Write},
    path::{Component, Path, PathBuf},
    process::{Command, Stdio},
};
use zip::write::SimpleFileOptions;

fn error(error: impl std::fmt::Display) -> String {
    error.to_string()
}

pub(super) fn compress(root: &Root, paths: &[String], name: &str) -> Result<String, String> {
    if paths.is_empty() {
        return Err("Nothing to compress.".into());
    }
    let sources = paths
        .iter()
        .map(|p| root.source(p))
        .collect::<Result<Vec<_>, _>>()?;
    let parent = sources[0].parent().ok_or("Missing parent")?;
    if sources.iter().any(|p| p.parent() != Some(parent)) {
        return Err("Select items from a single folder to compress them together.".into());
    }
    let name = if name.to_lowercase().ends_with(".zip") {
        name.to_owned()
    } else {
        format!("{name}.zip")
    };
    names::validate_name(&name)?;
    let destination = names::free_name(parent, &name)?;
    // Build under a private temporary name; failed compression never leaves a partial archive.
    root.ensure_identity()?;
    let mut temporary = tempfile::NamedTempFile::new_in(parent).map_err(error)?;
    {
        let mut zip = zip::ZipWriter::new(temporary.as_file_mut());
        for source in sources.iter() {
            add_zip(
                root,
                &mut zip,
                source,
                Path::new(source.file_name().ok_or("Missing name")?),
            )?;
        }
        zip.finish().map_err(error)?;
    }
    root.ensure_identity()?;
    temporary.persist_noclobber(&destination).map_err(error)?;
    root.relative(&destination)
}

fn add_zip<W: Write + io::Seek>(
    root: &Root,
    zip: &mut zip::ZipWriter<W>,
    source: &Path,
    name: &Path,
) -> Result<(), String> {
    let metadata = source.symlink_metadata().map_err(error)?;
    let name_string = name
        .to_string_lossy()
        .replace(std::path::MAIN_SEPARATOR, "/");
    let mut options =
        SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    if let Ok(modified) = metadata.modified() {
        let modified = time::OffsetDateTime::from(modified);
        let local = time::PrimitiveDateTime::new(modified.date(), modified.time());
        if let Ok(date) = zip::DateTime::try_from(local) {
            options = options.last_modified_time(date);
        }
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        options = options.unix_permissions(metadata.permissions().mode() & 0o777);
    }
    if metadata.file_type().is_symlink() {
        let target = fs::read_link(source).map_err(error)?;
        zip.add_symlink(name_string, target.to_string_lossy(), options)
            .map_err(error)?;
    } else if metadata.is_dir() {
        root.check(source)?;
        zip.add_directory(format!("{name_string}/"), options)
            .map_err(error)?;
        for entry in fs::read_dir(source).map_err(error)? {
            let entry = entry.map_err(error)?;
            add_zip(root, zip, &entry.path(), &name.join(entry.file_name()))?;
        }
    } else if metadata.is_file() {
        let mut file = root.open_file(source)?;
        zip.start_file(name_string, options).map_err(error)?;
        io::copy(&mut file, zip).map_err(error)?;
    } else {
        return Err("Special files cannot be compressed.".into());
    }
    Ok(())
}

pub(super) fn extract(root: &Root, path: &str) -> Result<String, String> {
    let archive = root.source(path)?;
    if !archive.is_file() {
        return Err("That isn't an archive file.".into());
    }
    let parent = archive.parent().ok_or("Missing parent")?;
    let name = archive
        .file_name()
        .ok_or("Missing archive name")?
        .to_string_lossy();
    let (stem, _) = names::split_name(&name);
    let destination = names::free_name(parent, if stem.is_empty() { "extracted" } else { stem })?;
    root.ensure_identity()?;
    let temporary = tempfile::Builder::new()
        .prefix(".vulcanus-extract-")
        .tempdir_in(parent)
        .map_err(error)?;
    let stage = temporary.path();
    let mut file = root.open_file(&archive)?;
    let mut signature = [0_u8; 512];
    let mut count = 0;
    while count < signature.len() {
        let read = file.read(&mut signature[count..]).map_err(error)?;
        if read == 0 {
            break;
        }
        count += read;
    }
    file.seek(SeekFrom::Start(0)).map_err(error)?;
    let gzip = signature.starts_with(&[0x1f, 0x8b]);
    let bzip = signature.starts_with(b"BZh");
    let xz = signature.starts_with(&[0xfd, b'7', b'z', b'X', b'Z', 0]);
    let zstd = signature.starts_with(&[0x28, 0xb5, 0x2f, 0xfd]);
    let tar = &signature[257..262] == b"ustar" || name.to_lowercase().ends_with(".tar");
    if signature.starts_with(b"PK\x03\x04")
        || signature.starts_with(b"PK\x05\x06")
        || signature.starts_with(b"PK\x07\x08")
    {
        extract_zip(file, stage)?;
    } else if tar || gzip || bzip || xz || zstd {
        let reader: Box<dyn Read> = if gzip {
            Box::new(flate2::read::MultiGzDecoder::new(file))
        } else if bzip {
            Box::new(bzip2::read::BzDecoder::new(file))
        } else if xz {
            Box::new(xz2::read::XzDecoder::new(file))
        } else if zstd {
            Box::new(zstd::stream::read::Decoder::new(file).map_err(error)?)
        } else {
            Box::new(file)
        };
        extract_tar(reader, stage)?;
    } else {
        // libarchive's bsdtar enables SECURE_SYMLINKS and SECURE_NODOTDOT by
        // default. Never use -P, and never fall back to a less secure extractor.
        let tool = which::which("bsdtar")
            .map_err(|_| "Needs bsdtar on your PATH to extract this archive format.".to_owned())?;
        let mut child = Command::new(tool)
            .args(["-xkf", "-"])
            .arg("-C")
            .arg(stage)
            .args([
                "--no-same-owner",
                "--no-same-permissions",
                "--no-acls",
                "--no-xattrs",
                "--no-fflags",
            ])
            .stdin(Stdio::from(file))
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(error)?;
        let mut stderr = child
            .stderr
            .take()
            .ok_or("Could not read archive tool errors")?;
        let mut recent = std::collections::VecDeque::with_capacity(8192);
        let mut buffer = [0_u8; 4096];
        loop {
            let count = stderr.read(&mut buffer).map_err(error)?;
            if count == 0 {
                break;
            }
            recent.extend(&buffer[..count]);
            while recent.len() > 8192 {
                recent.pop_front();
            }
        }
        let status = child.wait().map_err(error)?;
        if !status.success() {
            let bytes = recent.into_iter().collect::<Vec<_>>();
            let stderr = String::from_utf8_lossy(&bytes);
            let message = stderr
                .lines()
                .rev()
                .take(3)
                .collect::<Vec<_>>()
                .into_iter()
                .rev()
                .collect::<Vec<_>>()
                .join("\n");
            return Err(if message.is_empty() {
                format!("bsdtar exited with {status}")
            } else {
                message
            });
        }
        validate_tree(stage, stage)?;
    }
    root.ensure_identity()?;
    super::rename_no_replace(stage, &destination).map_err(error)?;
    root.relative(&destination)
}

// Accept ordinary relative archive paths only, regardless of the host's path syntax.
fn safe_path(path: &Path) -> Result<PathBuf, String> {
    let text = path.to_string_lossy();
    if text.contains('\\') || text.contains('\0') || text.as_bytes().get(1) == Some(&b':') {
        return Err("Archive contains an unsafe path.".into());
    }
    let mut clean = PathBuf::new();
    for component in path.components() {
        match component {
            Component::Normal(name) => clean.push(name),
            Component::CurDir => {}
            _ => return Err("Archive contains an unsafe path.".into()),
        }
    }
    Ok(clean)
}

fn link_path(entry: &Path, target: &Path, hard: bool) -> Result<PathBuf, String> {
    if target.is_absolute()
        || target.to_string_lossy().contains('\\')
        || target.to_string_lossy().as_bytes().get(1) == Some(&b':')
    {
        return Err("Archive link escapes the extraction folder.".into());
    }
    let mut result = if hard {
        PathBuf::new()
    } else {
        entry.parent().unwrap_or(Path::new("")).to_owned()
    };
    for part in target.components() {
        match part {
            Component::Normal(name) => result.push(name),
            Component::CurDir => {}
            Component::ParentDir if result.pop() => {}
            _ => return Err("Archive link escapes the extraction folder.".into()),
        }
    }
    Ok(result)
}

fn prepare_parent(stage: &Path, relative: &Path) -> Result<PathBuf, String> {
    let mut parent = stage.to_owned();
    if let Some(parts) = relative.parent() {
        for part in parts.components() {
            parent.push(part);
            match fs::create_dir(&parent) {
                Ok(()) => {}
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {
                    if !parent.symlink_metadata().map_err(error)?.is_dir() {
                        return Err("Archive writes through a link or file.".into());
                    }
                }
                Err(e) => return Err(error(e)),
            }
        }
    }
    Ok(stage.join(relative))
}

fn extract_zip(file: File, stage: &Path) -> Result<(), String> {
    let mut zip = zip::ZipArchive::new(file).map_err(error)?;
    let mut links = Vec::new();
    let mut directories = Vec::new();
    for index in 0..zip.len() {
        let mut entry = zip.by_index(index).map_err(error)?;
        let name = entry.name().map_err(error)?;
        let path = safe_path(Path::new(name.as_ref()))?;
        if path.as_os_str().is_empty() {
            continue;
        }
        let target = prepare_parent(stage, &path)?;
        if entry.is_symlink() {
            if entry.size() > 4096 {
                return Err("Archive link target is too long.".into());
            }
            let mut name = String::new();
            entry.read_to_string(&mut name).map_err(error)?;
            link_path(&path, Path::new(&name), false)?;
            links.push((path, PathBuf::from(name), false));
        } else if entry.is_dir() {
            match fs::create_dir(&target) {
                Ok(()) => {}
                Err(e)
                    if e.kind() == io::ErrorKind::AlreadyExists
                        && target.symlink_metadata().map_err(error)?.is_dir() => {}
                Err(e) => return Err(error(e)),
            }
            directories.push((
                target,
                entry.unix_mode(),
                zip_modified(entry.last_modified()),
            ));
        } else {
            let mut output = OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&target)
                .map_err(error)?;
            io::copy(&mut entry, &mut output).map_err(error)?;
            restore_metadata(
                &output,
                entry.unix_mode(),
                zip_modified(entry.last_modified()),
            )?;
        }
    }
    install_links(stage, links)?;
    validate_tree(stage, stage)?;
    restore_directories(directories)
}

fn extract_tar(mut reader: Box<dyn Read>, stage: &Path) -> Result<(), String> {
    let mut first = [0_u8; 512];
    reader.read_exact(&mut first).map_err(error)?;
    let mut archive = tar::Archive::new(io::Cursor::new(first).chain(reader));
    archive.set_overwrite(false);
    archive.set_preserve_mtime(false);
    let mut links = Vec::new();
    let mut directories = Vec::new();
    for entry in archive.entries().map_err(error)? {
        let mut entry = entry.map_err(error)?;
        let path = safe_path(&entry.path().map_err(error)?)?;
        if path.as_os_str().is_empty() {
            continue;
        }
        let kind = entry.header().entry_type();
        if kind.is_symlink() || kind.is_hard_link() {
            let target = entry
                .link_name()
                .map_err(error)?
                .ok_or("Archive link has no target")?
                .into_owned();
            link_path(&path, &target, kind.is_hard_link())?;
            links.push((path, target, kind.is_hard_link()));
        } else if kind.is_file() || kind.is_gnu_sparse() || kind.is_dir() {
            let target = prepare_parent(stage, &path)?;
            if kind.is_file() || kind.is_gnu_sparse() {
                let output = if kind.is_gnu_sparse() {
                    // The destination is validated and archive links are still deferred.
                    // Let tar seek over holes instead of materializing them with io::copy.
                    match entry.unpack(&target).map_err(error)? {
                        tar::Unpacked::File(file) => file,
                        _ => {
                            return Err(
                                "Sparse archive entry did not produce a regular file.".into()
                            )
                        }
                    }
                } else {
                    let mut output = OpenOptions::new()
                        .write(true)
                        .create_new(true)
                        .open(&target)
                        .map_err(error)?;
                    io::copy(&mut entry, &mut output).map_err(error)?;
                    output
                };
                let modified = entry.header().mtime().ok().and_then(|seconds| {
                    std::time::UNIX_EPOCH.checked_add(std::time::Duration::from_secs(seconds))
                });
                restore_metadata(&output, entry.header().mode().ok(), modified)?;
            } else {
                match fs::create_dir(&target) {
                    Ok(()) => {}
                    Err(e)
                        if e.kind() == io::ErrorKind::AlreadyExists
                            && target.symlink_metadata().map_err(error)?.is_dir() => {}
                    Err(e) => return Err(error(e)),
                }
                let modified = entry.header().mtime().ok().and_then(|seconds| {
                    std::time::UNIX_EPOCH.checked_add(std::time::Duration::from_secs(seconds))
                });
                directories.push((target, entry.header().mode().ok(), modified));
            }
        } else {
            return Err("Archive contains a special device or unsupported entry.".into());
        }
    }
    install_links(stage, links)?;
    validate_tree(stage, stage)?;
    restore_directories(directories)
}

fn zip_modified(date: Option<zip::DateTime>) -> Option<std::time::SystemTime> {
    date.and_then(|date| time::PrimitiveDateTime::try_from(date).ok())
        .map(|date| date.assume_utc().into())
}
fn restore_metadata(
    file: &File,
    mode: Option<u32>,
    modified: Option<std::time::SystemTime>,
) -> Result<(), String> {
    #[cfg(unix)]
    if let Some(mode) = mode {
        use std::os::unix::fs::PermissionsExt;
        file.set_permissions(fs::Permissions::from_mode(mode & 0o777))
            .map_err(error)?;
    }
    if let Some(modified) = modified {
        file.set_times(fs::FileTimes::new().set_modified(modified))
            .map_err(error)?;
    }
    Ok(())
}
fn restore_directories(
    mut directories: Vec<(PathBuf, Option<u32>, Option<std::time::SystemTime>)>,
) -> Result<(), String> {
    directories.sort_by_key(|(path, _, _)| std::cmp::Reverse(path.components().count()));
    for (path, mode, modified) in directories {
        restore_metadata(
            &super::open_directory(&path).map_err(error)?,
            mode,
            modified,
        )?;
    }
    Ok(())
}

fn install_links(stage: &Path, links: Vec<(PathBuf, PathBuf, bool)>) -> Result<(), String> {
    // Links are installed only after regular entries: no file write can traverse an archive link.
    // Hardlinks precede symlinks, and may point only at an existing regular file.
    for (path, target, hard) in links.iter().filter(|(_, _, hard)| *hard) {
        let destination = prepare_parent(stage, path)?;
        let source = stage.join(link_path(path, target, *hard)?);
        if !source.symlink_metadata().map_err(error)?.is_file()
            || !source.canonicalize().map_err(error)?.starts_with(stage)
        {
            return Err("Archive hardlink has an unsafe target.".into());
        }
        fs::hard_link(source, destination).map_err(error)?;
    }
    for (path, target, _) in links.iter().filter(|(_, _, hard)| !*hard) {
        let destination = prepare_parent(stage, path)?;
        #[cfg(unix)]
        std::os::unix::fs::symlink(target, destination).map_err(error)?;
        #[cfg(windows)]
        {
            if stage.join(link_path(path, target, false)?).is_dir() {
                std::os::windows::fs::symlink_dir(target, destination).map_err(error)?;
            } else {
                std::os::windows::fs::symlink_file(target, destination).map_err(error)?;
            }
        }
    }
    Ok(())
}

fn validate_tree(stage: &Path, directory: &Path) -> Result<(), String> {
    for entry in fs::read_dir(directory).map_err(error)? {
        let entry = entry.map_err(error)?;
        let path = entry.path();
        let meta = path.symlink_metadata().map_err(error)?;
        if meta.file_type().is_symlink() {
            let relative = path.strip_prefix(stage).map_err(error)?;
            let target = fs::read_link(&path).map_err(error)?;
            link_path(relative, &target, false)?;
            // Also check transitive links; broken links remain harmless but must be lexical-safe.
            if let Ok(real) = path.canonicalize() {
                if !real.starts_with(stage) {
                    return Err("Archive link escapes the extraction folder.".into());
                }
            }
        } else if meta.is_dir() {
            validate_tree(stage, &path)?;
        } else if !meta.is_file() {
            return Err("Archive contains a special file.".into());
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_cross_platform_archive_traversal() {
        for path in [
            "../escaped",
            "/etc/passwd",
            "a/../../out",
            "C:/escape",
            "a\\..\\escape",
        ] {
            assert!(safe_path(Path::new(path)).is_err(), "{path}");
        }
        assert_eq!(safe_path(Path::new("./a/b")).unwrap(), PathBuf::from("a/b"));
        assert!(link_path(Path::new("folder/link"), Path::new("../../out"), false).is_err());
        assert_eq!(
            link_path(Path::new("folder/link"), Path::new("../file"), false).unwrap(),
            PathBuf::from("file")
        );
    }
    #[test]
    fn zip_symlink_parent_cannot_escape() {
        let temp = tempfile::tempdir().unwrap();
        let archive_path = temp.path().join("evil.zip");
        let file = File::create(&archive_path).unwrap();
        let mut zip = zip::ZipWriter::new(file);
        zip.add_symlink("link", "../", SimpleFileOptions::default())
            .unwrap();
        zip.start_file("link/escaped", SimpleFileOptions::default())
            .unwrap();
        zip.write_all(b"secret").unwrap();
        zip.finish().unwrap();
        let stage = temp.path().join("stage");
        fs::create_dir(&stage).unwrap();
        assert!(extract_zip(File::open(archive_path).unwrap(), &stage).is_err());
        assert!(!temp.path().join("escaped").exists());
    }
    #[test]
    fn tar_link_cannot_write_outside_stage() {
        let temp = tempfile::tempdir().unwrap();
        let stage = temp.path().join("stage");
        fs::create_dir(&stage).unwrap();
        let mut builder = tar::Builder::new(Vec::new());
        let mut link = tar::Header::new_gnu();
        link.set_entry_type(tar::EntryType::Symlink);
        link.set_mode(0o777);
        link.set_size(0);
        link.set_link_name("../").unwrap();
        link.set_cksum();
        builder.append_data(&mut link, "link", io::empty()).unwrap();
        let mut file = tar::Header::new_gnu();
        file.set_mode(0o644);
        file.set_size(6);
        file.set_cksum();
        builder
            .append_data(&mut file, "link/escaped", &b"secret"[..])
            .unwrap();
        let bytes = builder.into_inner().unwrap();
        assert!(extract_tar(Box::new(io::Cursor::new(bytes)), &stage).is_err());
        assert!(!temp.path().join("escaped").exists());
        assert!(extract_tar(Box::new(io::empty()), &stage).is_err());
    }
    #[test]
    fn gzip_tar_stream_round_trip() {
        let temp = tempfile::tempdir().unwrap();
        let mut builder = tar::Builder::new(flate2::write::GzEncoder::new(
            Vec::new(),
            flate2::Compression::default(),
        ));
        let mut header = tar::Header::new_gnu();
        header.set_mode(0o644);
        header.set_size(5);
        header.set_mtime(1_700_000_000);
        header.set_cksum();
        builder
            .append_data(&mut header, "folder/file", &b"hello"[..])
            .unwrap();
        let bytes = builder.into_inner().unwrap().finish().unwrap();
        let decoder = flate2::read::MultiGzDecoder::new(io::Cursor::new(bytes));
        extract_tar(Box::new(decoder), temp.path()).unwrap();
        assert_eq!(
            fs::read_to_string(temp.path().join("folder/file")).unwrap(),
            "hello"
        );
    }
}

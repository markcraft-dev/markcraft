//! MarkCraft Native Messaging 本机写入宿主。
//!
//! 协议：Chrome Native Messaging 标准 framing（4 字节小端长度 + JSON）。
//! 请求：{"path": "/abs/path.md", "content": "..."}
//! 响应：{"ok": true} 或 {"ok": false, "error": "..."}
//!
//! 安全约束：仅接受绝对路径，且目标文件必须已存在——只覆盖、绝不新建；
//! 显式拒绝符号链接目标；缺省仅放行 Markdown/文本后缀（可用宿主同目录
//! allowed_paths.json 扩展白名单）；临时文件以 O_EXCL 独占创建，不跟随符号链接。

use std::io::{self, Read, Write};
use std::path::{Component, Path, PathBuf};

const MAX_MESSAGE_BYTES: u32 = 64 * 1024 * 1024;
const MAX_RESPONSE_BYTES: usize = 1024 * 1024;

/// 帧读取结果：区分正常 EOF 与超限/损坏帧。
enum ReadFrame {
    Message(Vec<u8>),
    TooLarge,
    Eof,
}

/// 读取一条 Native Messaging 帧；使用 `take()` 增量读取避免攻击者伪造 64 MiB 长度头触发空分配。
fn read_message(reader: &mut impl Read) -> ReadFrame {
    let mut len_buf = [0u8; 4];
    if reader.read_exact(&mut len_buf).is_err() {
        return ReadFrame::Eof;
    }
    let len = u32::from_le_bytes(len_buf);
    if len > MAX_MESSAGE_BYTES {
        return ReadFrame::TooLarge;
    }
    let mut buf = Vec::with_capacity((len as usize).min(64 * 1024));
    match reader.take(u64::from(len)).read_to_end(&mut buf) {
        Ok(n) if n == len as usize => ReadFrame::Message(buf),
        _ => ReadFrame::Eof,
    }
}

fn write_message(writer: &mut impl Write, value: &serde_json::Value) -> io::Result<()> {
    let mut bytes = value.to_string().into_bytes();
    if bytes.len() > MAX_RESPONSE_BYTES {
        bytes = error_response("response exceeded native messaging limit")
            .to_string()
            .into_bytes();
    }
    let len = (bytes.len() as u32).to_le_bytes();
    writer.write_all(&len)?;
    writer.write_all(&bytes)?;
    writer.flush()
}

fn error_response(message: &str) -> serde_json::Value {
    serde_json::json!({ "ok": false, "error": message })
}

/// 校验并规范化待写入目标路径：
/// 1. 必须为绝对路径且不含 `..` 父目录穿越段；
/// 2. 必须已存在、非符号链接、为普通文件（fail-closed）；
/// 3. 将父目录 `canonicalize()` 后与叶文件名重组，封堵中间目录软链绕过前缀白名单。
fn resolve_verified_target(raw_path: &str) -> Result<(PathBuf, std::fs::Metadata), String> {
    let target = Path::new(raw_path);
    if !target.is_absolute() {
        return Err("path must be absolute".to_string());
    }
    if target
        .components()
        .any(|c| matches!(c, Component::ParentDir))
    {
        return Err("path must not contain parent directory traversal".to_string());
    }
    let meta =
        std::fs::symlink_metadata(target).map_err(|_| "target file does not exist".to_string())?;
    if meta.file_type().is_symlink() {
        return Err("target is a symlink; refusing to replace".to_string());
    }
    if !meta.file_type().is_file() {
        return Err("target is not a regular file".to_string());
    }
    let parent = target
        .parent()
        .ok_or_else(|| "target has no parent".to_string())?;
    let file_name = target
        .file_name()
        .ok_or_else(|| "target has no file name".to_string())?;
    let canonical_parent = parent
        .canonicalize()
        .map_err(|e| format!("cannot canonicalize parent directory: {e}"))?;
    let canonical_target = canonical_parent.join(file_name);
    // 二次校验规范化后的叶节点不是符号链接（抵御父目录软链指向另一软链）
    let canonical_meta = std::fs::symlink_metadata(&canonical_target)
        .map_err(|_| "target file does not exist".to_string())?;
    if canonical_meta.file_type().is_symlink() || !canonical_meta.file_type().is_file() {
        return Err("target is a symlink; refusing to replace".to_string());
    }
    Ok((canonical_target, canonical_meta))
}

/// 处理单条写入请求；任何失败都以 {"ok": false, "error"} 响应而非 panic，
/// 保证与 Chrome 的通信通道始终干净。
pub fn handle_request(bytes: &[u8]) -> serde_json::Value {
    let req: serde_json::Value = match serde_json::from_slice(bytes) {
        Ok(value) => value,
        Err(e) => return error_response(&format!("invalid json: {e}")),
    };
    let Some(path) = req.get("path").and_then(|v| v.as_str()) else {
        return error_response("missing path");
    };
    let Some(content) = req.get("content").and_then(|v| v.as_str()) else {
        return error_response("missing content");
    };

    let (canonical_target, target_meta) = match resolve_verified_target(path) {
        Ok(v) => v,
        Err(msg) => return error_response(&msg),
    };
    // 写入门控（纵深防御）：缺省仅放行 Markdown 后缀，杜绝扩展上下文
    // 被攻破后覆写 ~/.zshrc 等任意既有文件；需要更宽时可配置 allowed_paths.json
    let allowed = AllowedPaths::load();
    if !allowed.allows(&canonical_target) {
        return error_response("target not allowed by write policy (allowed_paths.json)");
    }
    // 原子替换：先写同目录临时文件再 rename，避免中途失败损坏原文件
    match atomic_write(&canonical_target, content, &target_meta) {
        Ok(()) => serde_json::json!({ "ok": true }),
        Err(e) => error_response(&e),
    }
}

/// 写入策略：前缀或后缀命中即放行。缺省后缀白名单与扩展侧的 Markdown
/// 过滤清单一致，正常保存流不受影响。
struct AllowedPaths {
    prefixes: Vec<PathBuf>,
    suffixes: Vec<String>,
}

impl AllowedPaths {
    fn default_suffixes() -> Vec<String> {
        [".md", ".mkd", ".markdown", ".mdx", ".mdc"]
            .iter()
            .map(|s| (*s).to_string())
            .collect()
    }

    fn normalize_prefix(raw: &str) -> Option<PathBuf> {
        if raw.is_empty() {
            return None;
        }
        let p = PathBuf::from(raw);
        if !p.is_absolute() {
            return None;
        }
        // 目录存在时 canonicalize，保证与 canonical_target 同源（如 macOS /var -> /private/var）
        Some(p.canonicalize().unwrap_or(p))
    }

    fn from_json(value: &serde_json::Value) -> Self {
        let mut config = AllowedPaths {
            prefixes: Vec::new(),
            suffixes: Self::default_suffixes(),
        };
        if let Some(entries) = value.get("prefixes").and_then(|v| v.as_array()) {
            config.prefixes = entries
                .iter()
                .filter_map(|v| v.as_str().and_then(Self::normalize_prefix))
                .collect();
        }
        // 显式提供 `"suffixes": []` 时尊重用户意图（仅允许 prefixes 白名单），不再静默回退默认后缀
        if let Some(entries) = value.get("suffixes").and_then(|v| v.as_array()) {
            config.suffixes = entries
                .iter()
                .filter_map(|v| v.as_str().map(str::to_string))
                .collect();
        }
        config
    }

    /// 从配置目录或宿主同目录的 allowed_paths.json 读取可选配置：
    /// 优先 `~/.config/markcraft/allowed_paths.json`，其次可执行文件同目录 `allowed_paths.json`。
    /// 缺失或解析失败时使用缺省策略（失败安全）。
    fn load() -> Self {
        let mut candidates: Vec<PathBuf> = Vec::new();
        if let Ok(home) = std::env::var("HOME") {
            candidates.push(
                PathBuf::from(home)
                    .join(".config")
                    .join("markcraft")
                    .join("allowed_paths.json"),
            );
        }
        if let Ok(exe) = std::env::current_exe() {
            if let Some(dir) = exe.parent() {
                candidates.push(dir.join("allowed_paths.json"));
            }
        }
        for path in candidates {
            if let Ok(raw) = std::fs::read_to_string(&path) {
                if let Ok(value) = serde_json::from_str::<serde_json::Value>(&raw) {
                    return Self::from_json(&value);
                }
            }
        }
        AllowedPaths {
            prefixes: Vec::new(),
            suffixes: Self::default_suffixes(),
        }
    }

    fn allows(&self, target: &Path) -> bool {
        if target
            .components()
            .any(|c| matches!(c, Component::ParentDir))
        {
            return false;
        }
        // 使用 Path::starts_with 按路径分量比较，彻底杜绝 `/notes` 误匹配 `/notes-secret`
        if self
            .prefixes
            .iter()
            .any(|prefix| target.starts_with(prefix))
        {
            return true;
        }
        let lower = target.to_string_lossy().to_lowercase();
        self.suffixes
            .iter()
            .any(|suffix| !suffix.is_empty() && lower.ends_with(&suffix.to_lowercase()))
    }
}

/// 同目录写入临时文件后原子 rename 覆盖目标；失败时清理临时文件。
///
/// 安全与兼容性：
/// - 临时文件采用定长命名 `.markcraft-{pid}-{nanos}-{attempt}.tmp`（不拼接原文件名），
///   避免 70+ 汉字长文件名触发 `ENAMETOOLONG`；
/// - Unix 上以 `0o600` 权限 + `O_EXCL` 独占创建，避免写入窗口泄露 `0600` 敏感文件，
///   并在句柄上复原原文件权限位（`mode & 0o777`，剔除 setuid/setgid/sticky 位）。
fn atomic_write(target: &Path, content: &str, orig_meta: &std::fs::Metadata) -> Result<(), String> {
    let parent = target
        .parent()
        .ok_or_else(|| "target has no parent".to_string())?;
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);

    let mut created: Option<(PathBuf, std::fs::File)> = None;
    for attempt in 0..8u32 {
        let candidate = parent.join(format!(
            ".markcraft-{}-{nanos:x}-{attempt}.tmp",
            std::process::id()
        ));
        let mut opts = std::fs::OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        match opts.open(&candidate) {
            Ok(file) => {
                created = Some((candidate, file));
                break;
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(format!("create temp file failed: {e}")),
        }
    }
    let Some((tmp, mut file)) = created else {
        return Err("could not create a unique temp file".to_string());
    };

    let write_result = file
        .write_all(content.as_bytes())
        .and_then(|()| file.sync_all());
    if write_result.is_ok() {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let safe_mode = orig_meta.permissions().mode() & 0o777;
            let _ = file.set_permissions(std::fs::Permissions::from_mode(safe_mode));
        }
        #[cfg(not(unix))]
        {
            let _ = file.set_permissions(orig_meta.permissions());
        }
    }
    drop(file);

    let rename_result = match write_result {
        Err(e) => Err(e),
        Ok(()) => std::fs::rename(&tmp, target),
    };
    if let Err(e) = rename_result {
        let _ = std::fs::remove_file(&tmp);
        return Err(format!("write failed: {e}"));
    }
    Ok(())
}

fn main() {
    let mut stdin = std::io::stdin().lock();
    let mut stdout = std::io::stdout().lock();
    loop {
        match read_message(&mut stdin) {
            ReadFrame::Message(message) => {
                let response = handle_request(&message);
                if write_message(&mut stdout, &response).is_err() {
                    break;
                }
            }
            ReadFrame::TooLarge => {
                let _ = write_message(&mut stdout, &error_response("message exceeds 64 MiB limit"));
                break;
            }
            ReadFrame::Eof => break,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{error_response, handle_request, AllowedPaths};
    use std::path::{Path, PathBuf};

    fn temp_markdown_path(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join("markcraft-file-writer-tests");
        std::fs::create_dir_all(&dir).unwrap();
        dir.join(name)
    }

    #[test]
    fn overwrites_existing_file_in_place() {
        let path = temp_markdown_path("overwrite.md");
        std::fs::write(&path, "# 旧内容\n").unwrap();

        let request = serde_json::json!({
            "path": path.to_str().unwrap(),
            "content": "# 新内容\n\n正文"
        });
        let response = handle_request(request.to_string().as_bytes());
        assert_eq!(response["ok"], serde_json::json!(true));
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "# 新内容\n\n正文");
        std::fs::remove_file(&path).ok();
    }

    #[test]
    fn refuses_missing_target_without_creating() {
        let path = temp_markdown_path("definitely-missing.md");
        std::fs::remove_file(&path).ok();

        let request = serde_json::json!({ "path": path.to_str().unwrap(), "content": "x" });
        let response = handle_request(request.to_string().as_bytes());
        assert_eq!(response["ok"], serde_json::json!(false));
        assert!(!path.exists(), "不得新建文件");
    }

    #[test]
    fn refuses_relative_paths() {
        let request = serde_json::json!({ "path": "relative/a.md", "content": "x" });
        let response = handle_request(request.to_string().as_bytes());
        assert_eq!(response["ok"], serde_json::json!(false));
    }

    #[cfg(unix)]
    #[test]
    fn refuses_symlink_target_without_touching_it() {
        use std::os::unix::fs::symlink;

        let dir = std::env::temp_dir().join("markcraft-file-writer-tests");
        std::fs::create_dir_all(&dir).unwrap();
        let real = dir.join("symlink-target-real.md");
        let link = dir.join("symlink-target-link.md");
        std::fs::write(&real, "real bytes").unwrap();
        let _ = std::fs::remove_file(&link);
        symlink(&real, &link).unwrap();

        let request = serde_json::json!({ "path": link.to_str().unwrap(), "content": "x" });
        let response = handle_request(request.to_string().as_bytes());
        assert_eq!(response["ok"], serde_json::json!(false));
        // 软链本体与链接目标都必须原样保留
        assert!(link.symlink_metadata().unwrap().file_type().is_symlink());
        assert_eq!(std::fs::read_to_string(&real).unwrap(), "real bytes");

        let _ = std::fs::remove_file(&link);
        let _ = std::fs::remove_file(&real);
    }

    #[test]
    fn write_policy_rejects_non_markdown_targets() {
        let path = temp_markdown_path("no-extension-target");
        std::fs::write(&path, "old").unwrap();

        let request = serde_json::json!({ "path": path.to_str().unwrap(), "content": "x" });
        let response = handle_request(request.to_string().as_bytes());
        assert_eq!(response["ok"], serde_json::json!(false));
        assert_eq!(
            std::fs::read_to_string(&path).unwrap(),
            "old",
            "目标内容不得被改动"
        );
        std::fs::remove_file(&path).ok();
    }

    #[test]
    fn default_policy_allows_markdown_suffixes_only() {
        let policy = AllowedPaths {
            prefixes: Vec::new(),
            suffixes: AllowedPaths::default_suffixes(),
        };
        assert!(policy.allows(Path::new("/Users/x/notes/a.md")));
        assert!(policy.allows(Path::new("/Users/x/notes/a.markdown")));
        assert!(policy.allows(Path::new("/Users/x/notes/a.MDX")));
        assert!(!policy.allows(Path::new("/Users/x/notes/a.TXT")));
        assert!(!policy.allows(Path::new("/Users/x/.zshrc")));
        assert!(!policy.allows(Path::new("/Users/x/script.sh")));
    }

    #[test]
    fn prefix_whitelist_prevents_sibling_and_traversal_bypass() {
        let policy = AllowedPaths::from_json(&serde_json::json!({
            "prefixes": ["/Users/x/notes"],
            "suffixes": []
        }));
        assert!(policy.allows(Path::new("/Users/x/notes/config.json")));
        assert!(!policy.allows(Path::new("/Users/x/notes-secret/config.json")));
        assert!(!policy.allows(Path::new("/Users/x/notes/../../.zshrc")));
        // 显式 `"suffixes": []` 时不得回退默认 `.md` 后缀放行白名单外路径
        assert!(!policy.allows(Path::new("/Users/x/other/a.md")));
    }

    #[test]
    fn refuses_parent_dir_traversal_in_request() {
        let path = temp_markdown_path("traversal.md");
        std::fs::write(&path, "old").unwrap();
        let dir = path.parent().unwrap();
        let dirty = format!(
            "{}/../{}/traversal.md",
            dir.display(),
            dir.file_name().unwrap().to_string_lossy()
        );
        let request = serde_json::json!({ "path": dirty, "content": "hacked" });
        let response = handle_request(request.to_string().as_bytes());
        assert_eq!(response["ok"], serde_json::json!(false));
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "old");
        std::fs::remove_file(&path).ok();
    }

    #[test]
    fn atomic_write_handles_long_cjk_filename() {
        // 75 个汉字（225 字节）接近 255 字节文件系统上限；定长临时文件名应写入成功
        let long_name = format!("{}.md", "文".repeat(75));
        let path = temp_markdown_path(&long_name);
        std::fs::write(&path, "old").unwrap();
        let request = serde_json::json!({
            "path": path.to_str().unwrap(),
            "content": "long name ok"
        });
        let response = handle_request(request.to_string().as_bytes());
        assert_eq!(response["ok"], serde_json::json!(true));
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "long name ok");
        std::fs::remove_file(&path).ok();
    }

    #[test]
    fn framing_roundtrip_and_oversize_guard() {
        let mut buf = Vec::new();
        let payload = serde_json::json!({ "ok": true });
        super::write_message(&mut buf, &payload).unwrap();
        let mut cursor = std::io::Cursor::new(buf);
        match super::read_message(&mut cursor) {
            super::ReadFrame::Message(raw) => {
                let decoded: serde_json::Value = serde_json::from_slice(&raw).unwrap();
                assert_eq!(decoded, payload);
            }
            _ => panic!("expected framed message"),
        }
        // 超限长度头不得分配 64MiB 以上内存
        let huge = (super::MAX_MESSAGE_BYTES + 1).to_le_bytes();
        let mut huge_cursor = std::io::Cursor::new(huge.to_vec());
        assert!(matches!(
            super::read_message(&mut huge_cursor),
            super::ReadFrame::TooLarge
        ));
    }

    #[cfg(unix)]
    #[test]
    fn preserves_target_permissions_on_overwrite() {
        use std::os::unix::fs::PermissionsExt;

        let path = temp_markdown_path("permissions.md");
        std::fs::write(&path, "old").unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600)).unwrap();

        let request = serde_json::json!({ "path": path.to_str().unwrap(), "content": "secret" });
        let response = handle_request(request.to_string().as_bytes());
        assert_eq!(response["ok"], serde_json::json!(true));
        let mode = std::fs::metadata(&path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600, "覆盖保存不得放宽原文件权限");
        std::fs::remove_file(&path).ok();
    }

    #[test]
    fn atomic_write_leaves_no_temp_files() {
        let dir = std::env::temp_dir().join(format!(
            "markcraft-file-writer-atomic-{}",
            std::process::id()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("atomic.md");
        std::fs::write(&path, "old").unwrap();
        let request = serde_json::json!({
            "path": path.to_str().unwrap(),
            "content": "atomic content"
        });
        let response = handle_request(request.to_string().as_bytes());
        assert_eq!(response["ok"], serde_json::json!(true));
        let leftovers: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().starts_with(".markcraft-"))
            .collect();
        assert!(leftovers.is_empty(), "不应残留临时文件");
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "atomic content");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn rejects_malformed_json_and_missing_fields() {
        assert_eq!(handle_request(b"not json")["ok"], serde_json::json!(false));
        let no_path = serde_json::json!({ "content": "x" });
        assert_eq!(
            handle_request(no_path.to_string().as_bytes())["ok"],
            serde_json::json!(false)
        );
        let no_content = serde_json::json!({ "path": "/tmp/a.md" });
        assert_eq!(
            handle_request(no_content.to_string().as_bytes())["ok"],
            serde_json::json!(false)
        );
    }

    #[test]
    fn error_response_shape() {
        let value = error_response("boom");
        assert_eq!(value["ok"], serde_json::json!(false));
        assert_eq!(value["error"], serde_json::json!("boom"));
    }
}

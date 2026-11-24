//! 目录列表解析、过滤与树节点映射：`addRow(...)` 记录解析保留在此，
//! 网络请求与 DOM 兜底逻辑留在 JavaScript 层。

use serde::Serialize;

pub const MD_EXTENSIONS: [&str; 5] = [".md", ".mkd", ".markdown", ".mdx", ".mdc"];

const MAX_JS_SAFE_INT: i64 = 9_007_199_254_740_991;

#[derive(Serialize, Clone)]
pub struct DirectoryItem {
    pub name: String,
    pub path: String,
    pub is_folder: bool,
    pub size: u64,
    pub size_unit: String,
    pub timestamp: i64,
    pub date: String,
}

#[derive(Serialize)]
pub struct DirectoryScan {
    pub has_markdown: bool,
    pub subfolders: Vec<String>,
}

fn skip_ws(source: &str, cursor: &mut usize) {
    while *cursor < source.len() {
        let Some(ch) = source[*cursor..].chars().next() else {
            break;
        };
        if ch.is_ascii_whitespace() {
            *cursor += ch.len_utf8();
        } else {
            break;
        }
    }
}

fn expect_char(source: &str, cursor: &mut usize, expected: char) -> bool {
    skip_ws(source, cursor);
    if source[*cursor..].starts_with(expected) {
        *cursor += expected.len_utf8();
        true
    } else {
        false
    }
}

fn parse_hex4(source: &str, cursor: usize) -> Option<u16> {
    let slice = source.get(cursor..cursor + 4)?;
    if !slice.is_ascii() {
        return None;
    }
    u16::from_str_radix(slice, 16).ok()
}

/// 严格在当前游标处读取 JSON 双引号字符串字面量（允许前导空白），
/// 支持 `\uXXXX`（含 UTF-16 代理对）、`\b`/`\f`/`\n`/`\r`/`\t` 等标准转义。
fn read_quoted(source: &str, cursor: &mut usize) -> Option<String> {
    skip_ws(source, cursor);
    if !source[*cursor..].starts_with('"') {
        return None;
    }
    *cursor += 1;
    let mut value = String::new();
    while *cursor < source.len() {
        let ch = source[*cursor..].chars().next()?;
        *cursor += ch.len_utf8();
        if ch == '"' {
            return Some(value);
        }
        if ch == '\\' {
            let esc = source[*cursor..].chars().next()?;
            *cursor += esc.len_utf8();
            match esc {
                'n' => value.push('\n'),
                'r' => value.push('\r'),
                't' => value.push('\t'),
                'b' => value.push('\u{0008}'),
                'f' => value.push('\u{000C}'),
                'u' => {
                    if let Some(code) = parse_hex4(source, *cursor) {
                        *cursor += 4;
                        // 处理 UTF-16 代理对（如 Emoji）
                        if (0xD800..=0xDBFF).contains(&code) && source[*cursor..].starts_with("\\u")
                        {
                            if let Some(low) = parse_hex4(source, *cursor + 2) {
                                if (0xDC00..=0xDFFF).contains(&low) {
                                    *cursor += 6;
                                    let combined = 0x10000
                                        + (((code as u32 - 0xD800) << 10) | (low as u32 - 0xDC00));
                                    if let Some(decoded) = char::from_u32(combined) {
                                        value.push(decoded);
                                        continue;
                                    }
                                }
                            }
                        }
                        if let Some(decoded) = char::from_u32(code as u32) {
                            value.push(decoded);
                        }
                    } else {
                        value.push('u');
                    }
                }
                other => value.push(other),
            }
        } else {
            value.push(ch);
        }
    }
    None
}

/// 严格在当前游标处读取有符号整数（允许前导空白，不越界吞掉逗号或括号）。
fn read_number(source: &str, cursor: &mut usize) -> Option<i64> {
    skip_ws(source, cursor);
    let start = *cursor;
    let mut collected = 0usize;
    while *cursor < source.len() {
        let ch = source[*cursor..].chars().next()?;
        // 负号只允许出现在首位：`12-34` 这类混合符号串至少保留合法前缀 12
        let accepted = ch.is_ascii_digit() || (ch == '-' && collected == 0);
        if !accepted {
            break;
        }
        collected += 1;
        *cursor += ch.len_utf8();
    }
    source.get(start..*cursor)?.parse().ok()
}

pub fn is_markdown_filename(name: &str) -> bool {
    let lower = name.to_lowercase();
    MD_EXTENSIONS.iter().any(|ext| lower.ends_with(ext))
}

fn ensure_trailing_slash(url: &str) -> String {
    if url.ends_with('/') {
        url.to_string()
    } else {
        format!("{url}/")
    }
}

fn is_call_boundary(source: &str, match_start: usize) -> bool {
    if match_start == 0 {
        return true;
    }
    let Some(prev) = source[..match_start].chars().next_back() else {
        return true;
    };
    // 排除 `myaddRow(`、`obj.addRow(` 等非顶层调用
    !(prev.is_ascii_alphanumeric() || prev == '_' || prev == '$' || prev == '.')
}

/// 尝试在 `addRow(` 之后严格解析 7 个逗号分隔参数和右括号；
/// 失败时返回 None，不污染外层扫描游标（从而安全跳过 `function addRow(...)` 定义）。
fn try_parse_add_row_call(source: &str, after_open_paren: usize) -> Option<(DirectoryItem, usize)> {
    let mut cursor = after_open_paren;
    let name = read_quoted(source, &mut cursor)?;
    if !expect_char(source, &mut cursor, ',') {
        return None;
    }
    let path = read_quoted(source, &mut cursor)?;
    if !expect_char(source, &mut cursor, ',') {
        return None;
    }
    let is_folder = read_number(source, &mut cursor)? != 0;
    if !expect_char(source, &mut cursor, ',') {
        return None;
    }
    let raw_size = read_number(source, &mut cursor)?;
    let size = raw_size.clamp(0, MAX_JS_SAFE_INT) as u64;
    if !expect_char(source, &mut cursor, ',') {
        return None;
    }
    let size_unit = read_quoted(source, &mut cursor)?;
    if !expect_char(source, &mut cursor, ',') {
        return None;
    }
    let timestamp = read_number(source, &mut cursor)?.clamp(-MAX_JS_SAFE_INT, MAX_JS_SAFE_INT);
    if !expect_char(source, &mut cursor, ',') {
        return None;
    }
    let date = read_quoted(source, &mut cursor)?;
    if !expect_char(source, &mut cursor, ')') {
        return None;
    }
    Some((
        DirectoryItem {
            name,
            path,
            is_folder,
            size,
            size_unit,
            timestamp,
            date,
        },
        cursor,
    ))
}

/// 解析目录页面的 addRow 调用。
pub fn parse_directory(source: &str) -> Vec<DirectoryItem> {
    let mut cursor = 0;
    let mut items = Vec::new();
    while let Some(offset) = source[cursor..].find("addRow(") {
        let match_start = cursor + offset;
        let after_paren = match_start + 7;
        if is_call_boundary(source, match_start) {
            if let Some((item, next_cursor)) = try_parse_add_row_call(source, after_paren) {
                items.push(item);
                cursor = next_cursor;
                continue;
            }
        }
        cursor = after_paren;
    }
    items
}

/// 过滤隐藏文件与非 Markdown 条目，保持原有顺序；字段映射沿用 JS 端的 `mapToTreeNodes`。
pub fn filter_directory(source: &str) -> Vec<DirectoryItem> {
    parse_directory(source)
        .into_iter()
        .filter(|item| !item.name.starts_with('.'))
        .filter(|item| item.is_folder || is_markdown_filename(&item.name))
        .collect()
}

/// 单页扫描：是否直接包含非隐藏 Markdown 文件，以及需要继续递归的子目录 URL。
pub fn scan_directory(source: &str, base_url: &str) -> DirectoryScan {
    let base = ensure_trailing_slash(base_url);
    let mut subfolders = Vec::new();
    for item in parse_directory(source) {
        if item.name.starts_with('.') {
            continue;
        }
        if !item.is_folder && is_markdown_filename(&item.name) {
            return DirectoryScan {
                has_markdown: true,
                subfolders: Vec::new(),
            };
        }
        if item.is_folder {
            subfolders.push(format!("{}{}", base, item.path));
        }
    }
    DirectoryScan {
        has_markdown: false,
        subfolders,
    }
}

/// 从工作区根 URL 推导目标文件的全部祖先目录 URL（自根向下）。
/// 前缀判断使用补齐尾斜杠后的根 URL，避免 `/root` 误匹配 `/root2` 下的文件，
/// 并先剥离 `?query` 与 `#hash`，避免锚点含 `/` 污染祖先路径。
pub fn ancestor_folder_urls(root_url: &str, target_file_url: &str) -> Vec<String> {
    let mut ancestors = Vec::new();
    let clean_root = root_url.split(['?', '#']).next().unwrap_or(root_url);
    let clean_target = target_file_url
        .split(['?', '#'])
        .next()
        .unwrap_or(target_file_url);
    let root = ensure_trailing_slash(clean_root);
    if !clean_target.starts_with(&root) {
        return ancestors;
    }

    let relative = &clean_target[root.len()..];
    let mut segments: Vec<&str> = relative.split('/').filter(|s| !s.is_empty()).collect();
    segments.pop(); // 末段是文件名

    let mut current = root;
    for seg in segments {
        current = format!("{current}{seg}/");
        ancestors.push(current.clone());
    }
    ancestors
}

#[cfg(test)]
mod tests {
    use super::{
        ancestor_folder_urls, filter_directory, is_markdown_filename, parse_directory,
        scan_directory,
    };

    const SAMPLE: &str = r#"addRow("notes", "notes/", 1, 4096, "4 KB", 1725000000, "2024-08-30");
addRow("README.md", "README.md", 0, 1024, "1 KB", 1725000001, "2024-08-30");
addRow(".hidden.md", ".hidden.md", 0, 10, "10 B", 0, "1970-01-01");
addRow("logo.png", "logo.png", 0, 2048, "2 KB", 0, "1970-01-01");
addRow("guide.markdown", "guide.markdown", 0, 8, "8 B", 1725000002, "2024-08-30");"#;

    #[test]
    fn reads_utf8_and_escaped_values() {
        let mut cursor = 0;
        assert_eq!(
            super::read_quoted(r#"  "中文 \"文"  "#, &mut cursor),
            Some("中文 \"文".to_string())
        );
    }

    #[test]
    fn reads_numbers_after_separators() {
        let mut cursor = 0;
        assert_eq!(super::read_number("  -42,", &mut cursor), Some(-42));
    }

    #[test]
    fn keeps_valid_prefix_of_mixed_sign_numbers() {
        // 混合符号串不再整体解析失败归 0，保留首个合法数字前缀
        let mut cursor = 0;
        assert_eq!(super::read_number("12-34", &mut cursor), Some(12));
    }

    #[test]
    fn detects_markdown_filenames() {
        assert!(is_markdown_filename("A.MD"));
        assert!(is_markdown_filename("guide.mdx"));
        assert!(!is_markdown_filename("notes.txt"));
        assert!(!is_markdown_filename("photo.png"));
    }

    #[test]
    fn parses_real_chromium_listing_skipping_function_definition_and_unicode_escapes() {
        let html = r#"<script>
function addRow(name, url, isdir, size, size_string, date_modified, date_modified_string) {
  if (name == "." || name == "..") return;
  var r = document.getElementById("tbody");
}
</script>
<script>addRow("a\u0026b.md","a%26b.md",0,128,"128 B",1700000000,"2023/11/14");</script>
<script>addRow("notes","notes/",1,0,"",1700000001,"2023/11/14");</script>"#;
        let items = parse_directory(html);
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].name, "a&b.md");
        assert!(!items[0].is_folder);
        assert_eq!(items[1].name, "notes");
        assert!(items[1].is_folder);
        assert_eq!(items[1].size_unit, "");
    }

    #[test]
    fn scan_directory_ignores_hidden_markdown_files() {
        let hidden_only = r#"addRow(".hidden.md", ".hidden.md", 0, 10, "10 B", 0, "-");"#;
        let scan = scan_directory(hidden_only, "file:///docs");
        assert!(!scan.has_markdown);
        assert!(scan.subfolders.is_empty());
    }

    #[test]
    fn ancestor_urls_strip_query_and_hash() {
        let urls = ancestor_folder_urls("file:///root/", "file:///root/a/doc.md#sec/sub?x=1/2");
        assert_eq!(urls, vec!["file:///root/a/".to_string()]);
    }

    #[test]
    fn parses_rows_in_order() {
        let items = parse_directory(SAMPLE);
        assert_eq!(items.len(), 5);
        assert!(items[0].is_folder);
        assert_eq!(items[1].size, 1024);
        assert_eq!(items[4].size_unit, "8 B");
    }

    #[test]
    fn filter_directory_drops_hidden_and_non_markdown() {
        let items = filter_directory(SAMPLE);
        let names: Vec<&str> = items.iter().map(|i| i.name.as_str()).collect();
        assert_eq!(names, vec!["notes", "README.md", "guide.markdown"]);
        assert_eq!(items[1].size, 1024);
    }

    #[test]
    fn scan_directory_reports_markdown_and_subfolders() {
        let scan = scan_directory(SAMPLE, "file:///docs");
        assert!(scan.has_markdown);
        assert!(scan.subfolders.is_empty());

        let folders_only = r#"addRow("empty", "empty/", 1, 0, "0 B", 0, "-");
addRow(".git", ".git/", 1, 0, "0 B", 0, "-");
addRow("assets", "assets/", 1, 0, "0 B", 0, "-");"#;
        let scan = scan_directory(folders_only, "file:///docs");
        assert!(!scan.has_markdown);
        assert_eq!(
            scan.subfolders,
            vec![
                "file:///docs/empty/".to_string(),
                "file:///docs/assets/".to_string()
            ]
        );
    }

    #[test]
    fn ancestor_urls_walk_from_root() {
        let urls = ancestor_folder_urls("file:///root/", "file:///root/a/b/readme.md");
        assert_eq!(
            urls,
            vec![
                "file:///root/a/".to_string(),
                "file:///root/a/b/".to_string()
            ]
        );
        assert!(ancestor_folder_urls("file:///root/", "https://elsewhere/x.md").is_empty());
    }

    #[test]
    fn ancestor_urls_do_not_match_prefix_sibling() {
        // 根 URL 无尾斜杠时不得按裸字符串前缀误匹配同级目录（/root vs /root2）
        assert!(ancestor_folder_urls("file:///root", "file:///root2/a.md").is_empty());
        let urls = ancestor_folder_urls("file:///root", "file:///root/sub/a.md");
        assert_eq!(urls, vec!["file:///root/sub/".to_string()]);
    }
}

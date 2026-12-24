//! CLI parsing, argument quoting, and ephemeral AppContainer profile naming.

use std::env;
use std::time::{SystemTime, UNIX_EPOCH};

pub const SANDBOX_PROTOCOL_MARKER: &str = "ephemeral-sid-v2";
const MAX_PROFILE_NAME_LEN: usize = 64;

#[derive(Debug, Default, PartialEq, Eq)]
pub struct CliArgs {
    pub probe: bool,
    pub mode: String,
    pub scope: Option<String>,
    pub rw_paths: Vec<String>,
    pub ro_paths: Vec<String>,
    pub deny_paths: Vec<String>,
    pub cwd: Option<String>,
    pub command: Vec<String>,
}

pub fn parse_args_from<I>(iter: I) -> Result<CliArgs, String>
where
    I: IntoIterator<Item = String>,
{
    let mut out = CliArgs::default();
    let mut it = iter.into_iter();
    while let Some(arg) = it.next() {
        match arg.as_str() {
            "--probe" => out.probe = true,
            "--mode" => out.mode = it.next().ok_or("missing value for --mode")?,
            "--scope" => out.scope = Some(it.next().ok_or("missing value for --scope")?),
            "--rw" => out.rw_paths.push(it.next().ok_or("missing value for --rw")?),
            "--ro" => out.ro_paths.push(it.next().ok_or("missing value for --ro")?),
            "--deny" => out.deny_paths.push(it.next().ok_or("missing value for --deny")?),
            "--cwd" => out.cwd = Some(it.next().ok_or("missing value for --cwd")?),
            "--" => {
                out.command.extend(it);
                break;
            }
            other => return Err(format!("unknown argument: {other}")),
        }
    }
    Ok(out)
}

pub fn parse_args() -> Result<CliArgs, String> {
    parse_args_from(env::args().skip(1))
}

pub fn sanitize_token(raw: &str, max_len: usize) -> String {
    let mut cleaned = String::with_capacity(max_len.min(raw.len()));
    for ch in raw.chars() {
        if ch.is_ascii_alphanumeric() || ch == '.' || ch == '_' || ch == '-' {
            cleaned.push(ch);
            if cleaned.len() >= max_len {
                break;
            }
        }
    }
    if cleaned.is_empty() {
        "default".to_string()
    } else {
        cleaned
    }
}

/// Build a unique per-invocation AppContainer profile name (<= 64 ASCII chars).
/// Never reuses a machine-wide global profile across lanes or workspaces.
pub fn build_ephemeral_profile_name(mode: &str, scope: Option<&str>, pid: u32, nonce: u64) -> String {
    let mode_tok = sanitize_token(if mode.is_empty() { "run" } else { mode }, 12);
    let scope_tok = sanitize_token(scope.unwrap_or("anon"), 12);
    let base = format!("Trainer.{mode_tok}.{scope_tok}.{pid}.{nonce:x}");
    if base.len() <= MAX_PROFILE_NAME_LEN {
        base
    } else {
        base.chars().take(MAX_PROFILE_NAME_LEN).collect()
    }
}

pub fn next_nonce() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos() as u64)
        .unwrap_or(0)
        ^ 0x9e37_79b9_7f4a_7c15
}

pub fn quote_windows_arg(arg: &str) -> String {
    if !arg.is_empty() && !arg.chars().any(|c| c == ' ' || c == '\t' || c == '"') {
        return arg.to_string();
    }
    let mut out = String::from("\"");
    let mut backslashes = 0usize;
    for ch in arg.chars() {
        if ch == '\\' {
            backslashes += 1;
        } else if ch == '"' {
            out.push_str(&"\\".repeat(backslashes * 2 + 1));
            out.push('"');
            backslashes = 0;
        } else {
            out.push_str(&"\\".repeat(backslashes));
            out.push(ch);
            backslashes = 0;
        }
    }
    out.push_str(&"\\".repeat(backslashes * 2));
    out.push('"');
    out
}

/// Build the Windows command line string for `CreateProcessW`.
///
/// For `cmd.exe /c` (or `/k`) invocations, add `/s` and wrap the raw tail in
/// a single outer quote pair so `cmd.exe` executes inner quotes verbatim
/// instead of misparsing CRT-style backslash escapes (`\"`).
pub fn build_windows_command_line(command: &[String]) -> String {
    if command.len() >= 3 {
        let bin = &command[0];
        let base = bin.rsplit(['\\', '/']).next().unwrap_or(bin);
        let is_cmd = base.eq_ignore_ascii_case("cmd") || base.eq_ignore_ascii_case("cmd.exe");
        let flag = &command[command.len() - 2];
        let is_exec_flag = flag.eq_ignore_ascii_case("/c") || flag.eq_ignore_ascii_case("/k");
        let switches = &command[1..command.len() - 2];
        if is_cmd && is_exec_flag && switches.iter().all(|s| s.starts_with('/')) {
            let mut merged: Vec<&str> = switches.iter().map(String::as_str).collect();
            if !merged.iter().any(|s| s.eq_ignore_ascii_case("/s")) {
                merged.push("/s");
            }
            let raw_cmd = &command[command.len() - 1];
            return format!(
                "{} {} {} \"{}\"",
                quote_windows_arg(bin),
                merged.join(" "),
                flag,
                raw_cmd
            );
        }
    }
    command
        .iter()
        .map(|a| quote_windows_arg(a))
        .collect::<Vec<_>>()
        .join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_scope_and_command_separator() {
        let parsed = parse_args_from([
            "--mode".into(),
            "library-exec".into(),
            "--scope".into(),
            "ws-abc123".into(),
            "--rw".into(),
            "C:\\lib".into(),
            "--deny".into(),
            "C:\\lib\\.trash".into(),
            "--".into(),
            "cmd.exe".into(),
            "/c".into(),
            "echo hi".into(),
        ])
        .unwrap();
        assert_eq!(parsed.mode, "library-exec");
        assert_eq!(parsed.scope.as_deref(), Some("ws-abc123"));
        assert_eq!(parsed.rw_paths, vec!["C:\\lib"]);
        assert_eq!(parsed.deny_paths, vec!["C:\\lib\\.trash"]);
        assert_eq!(parsed.command, vec!["cmd.exe", "/c", "echo hi"]);
    }

    #[test]
    fn ephemeral_profile_names_are_bounded_ascii_and_unique() {
        let a = build_ephemeral_profile_name("library-exec", Some("workspace/with:symbols!@#123456789"), 42, 0xabc);
        let b = build_ephemeral_profile_name("library-exec", Some("workspace/with:symbols!@#123456789"), 42, 0xabd);
        assert_ne!(a, b);
        assert!(a.len() <= MAX_PROFILE_NAME_LEN);
        assert!(a.starts_with("Trainer."));
        assert!(a.bytes().all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c)));
    }

    #[test]
    fn quote_windows_arg_handles_spaces_and_quotes() {
        assert_eq!(quote_windows_arg("plain"), "plain");
        assert_eq!(quote_windows_arg("a b"), "\"a b\"");
        assert_eq!(quote_windows_arg("a\\\"b"), "\"a\\\\\\\"b\"");
    }

    #[test]
    fn build_windows_command_line_preserves_cmd_c_inner_quotes() {
        let cmd = vec![
            "cmd.exe".into(),
            "/d".into(),
            "/c".into(),
            "echo ok > \"C:\\tmp\\rw\\out.txt\"".into(),
        ];
        assert_eq!(
            build_windows_command_line(&cmd),
            "cmd.exe /d /s /c \"echo ok > \"C:\\tmp\\rw\\out.txt\"\""
        );
    }
}

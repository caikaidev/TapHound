#!/bin/zsh -f
# Finder entry point for macOS. Hand each selected local path to Node as one argument.
export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"
function review_feedback_archives() {
  if ! command -v node >/dev/null; then
    print -u2 '未找到 Node.js，请使用已安装 Node.js 22 或更新版本的终端。'
    return 1
  fi
  local node_version
  if ! node_version=$(node --version 2>/dev/null) || [[ "$node_version" != v<22->.* ]]; then
    print -u2 '分析器需要 Node.js 22 或更新版本。请在已启用该版本的终端运行分析命令。'
    return 1
  fi
  local selected
  selected=$(osascript 2>/dev/null <<'APPLESCRIPT'
try
  set archives to choose file with prompt "选择一份或多份完整的 feedback.zip（按住 Command 多选）" with multiple selections allowed
  set paths to {}
  repeat with archive in archives
    set filename to POSIX path of archive
    if filename contains linefeed or filename contains return then error "Unsupported filename"
    set end of paths to filename
  end repeat
  set AppleScript's text item delimiters to linefeed
  return paths as text
on error number -128
  return ""
end try
APPLESCRIPT
  ) || { print -u2 '无法选择文件，请使用终端中的 --share 命令。'; return 1; }
  [[ -n "$selected" ]] || return 0
  node "$analyzer" --share -- "${(@f)selected}"
}
analyzer="${0:A:h}/analyze-feedback.mjs"
review_feedback_archives
result=$?
if [[ -t 0 ]]; then
  read -r '?按回车结束。'
fi
exit "$result"

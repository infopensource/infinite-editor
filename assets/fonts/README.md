# 应用字体

此目录由 Dioxus 随应用打包，字体不需要安装到操作系统。下载的原始文件保持不变；许可证与字体放在同一子目录。`SOURCES.json` 记录固定的上游提交、下载地址和 SHA-256。

| 字体 | 用途 | 许可证 |
| --- | --- | --- |
| Noto Sans CJK SC | 简体中文无衬线字体 | SIL Open Font License 1.1 |
| Noto Serif CJK SC | 简体中文衬线字体 | SIL Open Font License 1.1 |
| Carlito | 拉丁文字，Calibri 度量兼容字体 | SIL Open Font License 1.1 |

上游：[Noto CJK](https://github.com/notofonts/noto-cjk)、[Carlito](https://github.com/googlefonts/carlito)。可使用、嵌入和随软件再分发，须保留相应版权及许可证；完整条件见各子目录 `OFL.txt`。这些字体有明确的开源许可，并非无版权字体。

## 添加自己的字体

桌面应用启动时创建并扫描用户字体目录，也扫描可执行文件旁的 `fonts/` 目录。支持 `.ttf`、`.otf`，可放入子目录，添加后重启应用。

- Linux：`$XDG_CONFIG_HOME/infinite-editor/fonts/`，默认 `~/.config/infinite-editor/fonts/`。
- macOS：`~/Library/Application Support/infinite-editor/fonts/`。
- Windows：`%APPDATA%/infinite-editor/fonts/`。
- 可用 `INFINITE_EDITOR_FONT_DIR` 指定替代目录。

桌面版还会读取系统及用户字体目录中的 TTF、OTF、TTC、OTC 字体，列表标明来源。系统字体只读取，不复制或改动。

网页版使用本目录内置字体；支持 Local Font Access 的浏览器可在下拉列表中点击“读取系统字体”，授权后列出本机字体。其他浏览器也可直接输入本机已安装的字体名称。

## 校验下载文件

在项目根目录运行：

```sh
python3 - <<'PY'
import hashlib, json
from pathlib import Path
root = Path('assets/fonts')
for entry in json.loads((root / 'SOURCES.json').read_text()):
    path = root / entry['file']
    assert hashlib.sha256(path.read_bytes()).hexdigest() == entry['sha256'], path
    print('OK', path)
PY
```

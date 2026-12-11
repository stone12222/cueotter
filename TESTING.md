# 测试与验证

## 测试范围

- 核心逻辑与音频客户端：94 项测试，覆盖 TXT 解析、分页与分句、数字与缩写归一化、自然表达、重复词定位、自定义人名读法、跨句跟随、静音、重采样、权限错误和断线恢复。
- 浏览器交互：20 个场景，在 Chromium 和 WebKit 中分别运行，覆盖文件导入、设置保存、跟读高亮、换页提醒、暂停恢复、键盘快捷键、手动校正、读法冲突提示及页面布局。
- 本机 HTTP 服务：4 项测试，覆盖健康检查、内部文件访问限制、跨站请求拒绝、无效音频拒绝，以及静音不产生转写。
- 真实本机识别链路：使用合成音频作为 Chromium 虚拟麦克风输入，经过 PCM 采集、本机 Whisper 推理、文字匹配和页面高亮。覆盖换页、口语改写、重复短语和已配置的人名读法。

验证环境：macOS / Apple Silicon、Python 3.12、Whisper tiny.en 与 base（CPU int8）。界面自动化使用隔离的 Chromium 和 WebKit。WebKit 自动化不能替代真实 Safari 麦克风权限和输入设备检查。

## 运行核心测试

需要 Node.js 18+，无需安装前端依赖：

```sh
npm test
```

## 运行浏览器与服务测试

先安装 Playwright 及 Chromium、WebKit 测试浏览器，并运行本机服务：

```sh
python3 server.py --no-open
```

在另一个终端运行：

```sh
node --test tests/browser.test.js
TEST_BROWSER=webkit node --test tests/browser.test.js
```

服务测试要求本机模型已安装，并且健康检查中的识别状态为 ready：

```sh
python3 -m unittest discover -s tests -p '*_test.py' -v
```

## 运行真实音频测试

本机 Whisper 模型就绪后，逐个运行以下命令，避免争用同一个模型：

```sh
# 默认场景：误读恢复、换页和下一页跟随
node --test tests/local-browser.test.js
# 口语改写
TEST_AUDIO_CASE=natural node --test tests/local-browser.test.js
# 同一句中重复短语的误推进保护
TEST_AUDIO_CASE=repeated node --test tests/local-browser.test.js
# 已配置的人名读法
TEST_AUDIO_CASE=name node --test tests/local-browser.test.js
```

合成音频保存在 `tests/fixtures/`。重复短语场景中，音频只读一次短语，稿子重复三次；测试确认静音后仍停在第二次出现的位置。人名场景检查已配置的拼音读法能对应稿中的中文姓名，并在进入下一句后保持位置。

也可使用自定义 WAV 测试音频链路；音频内容需要与 `tests/local-browser.test.js` 中对应的测试稿一致：

```sh
TEST_AUDIO_WAV=/absolute/path/english.wav node --test tests/local-browser.test.js
TEST_AUDIO_WAV=/absolute/path/chinese.wav TEST_AUDIO_LANGUAGE=zh node --test tests/local-browser.test.js
```

输入 WAV 须为单声道、16-bit PCM，建议使用 16 kHz 采样率，并在末尾保留 1–2 秒静音。测试输出及截图保存在不纳入版本控制的 `test-results/` 目录。

## 跟随与容错检查

- 同一段语音的临时结果和修订不能重复累计；已读前缀不能再次推进下一句。
- 重复词按出现位置分别匹配；孤立的未来关键词不能直接跳过未读内容。
- 自然表达允许填充词、部分删减、常见换词和适度调整词序；证据不足时保留当前位置。
- 自定义读法保留原稿显示位置，不同姓名不能共用冲突别名；词表随当前句更新，并有长度限制。
- 页末等待最终结果后提醒换页；暂停时倒计时冻结，继续后恢复。
- 手动定位会清除旧匹配状态；迟到的识别结果不能覆盖新的位置。
- 数字归一化接受不同读法，同时保持不同数值之间的区别。

## 验证边界

浏览器交互测试注入转写结果，用于可重复地检查跟随和操作行为；真实音频测试使用本机 Whisper 实际推理。合成音频通过测试不代表所有真人口音、背景声、输入设备、姓名或中英混读都能准确识别。

实际使用前，应在演讲设备上确认麦克风权限、识别语言和输入设备，并试读一段。识别跟丢时，可点击词语、按 R 重读本句，或按 → 手动结束本句。

浏览器在线识别的服务可用性取决于浏览器厂商与网络。本机模式在模型安装完成后无需联网。

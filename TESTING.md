# 验证记录

自然表达更新新增了填充词、词序调整、删减句尾、接续下一句、重复结果和误跳保护测试。默认自然表达可切回按稿朗读，设置会保存。使用本机 Whisper 对口语化合成音频做完整跟随和换页测试，音频在 `tests/fixtures/english-natural.wav`。通过 `TEST_AUDIO_CASE=natural node --test tests/local-browser.test.js` 可复跑。另覆盖说话恰好在滚动音频窗口末尾停止时的最终确认。

重复关键词复查修复了按词值去重导致的位置丢失：同一句的三处 Apple 现在分别计数，识别结果修订不会重复累计，已读的转写前缀不会复用于下一句。回归包含重复从句、连续相同句子、只有常用词的短句、独立语音段顺序推进、识别器回头增删填充词和停顿后的最终确认。真实音频负例 `tests/fixtures/english-apple-once.wav` 只说一次 “Apple is fast”，稿子中重复三次；测试等待最终转写和静音，确认高亮停在第二处 Apple、没有完成或换页。复跑：`TEST_AUDIO_CASE=repeated node --test tests/local-browser.test.js`。本轮重复词和口语改写的实际音频测试均使用默认 tiny.en 模型通过。

验证日期：2026-12-10。环境：本机 macOS / Apple Silicon、Python 3.12、本机 Whisper base（CPU int8）、隔离 Chromium 测试浏览器。Safari 另做实际界面检查。

## 自动化范围

- 核心、口语形式与音频客户端：94 项测试。包括中英文与小数/缩写分句、数字和字母读法、TXT 分页、重复识别去重、漏词/重复恢复、自然表达与重复词位置、跨句跟随、页末等待最终结果、WAV 编码、48 kHz 重采样、静音不发请求、暂停后的迟到麦克风授权清理、权限错误和断线恢复。
- 浏览器交互：20 个场景，在 Chromium 和 WebKit 中分别运行。包括文件导入、重复临时结果、重复词和相同句子、自然表达、停顿不推进、逐句窗口、1 秒 / 2 秒换页、倒计时暂停恢复、立即继续、快捷键、点击定位、中文及自定义符号、草稿保存、错误提示、模拟演示、UTF-16、HTML 作为纯文字处理、桌面及 390px 手机布局。
- 本机 HTTP 服务：4 项测试。包括健康状态、模型与内部文件不可下载、跨站音频请求拒绝、无效/过长音频拒绝，以及静音不产生识别文字。
- **真实离线识别链路：英语与普通话各 1 项。** 使用 macOS 合成语音 WAV 作为虚拟麦克风输入。经过浏览器 PCM 采集、短片段上传到本机、Whisper 实际推理、文字对齐与高亮、页末提醒，最终进入下一页第一词。这里没有模拟语音识别结果。

英文音频：

> Good morning everyone. Today I will walk you through our research.

中文音频：

> 大家好，今天介绍我们的研究。谢谢大家。

测试输出与页面截图保存在 `test-results/`，包括 `local-english-transcripts.json`、`local-chinese-transcripts.json`、桌面 / 手机截图和实际音频触发的换页提示截图。

## Mac 英文容错复查

在 macOS 上用 Chromium 和 WebKit 分别检查 TXT 导入、识别结果变化、手动结束普通句、页末和整篇。覆盖带 BOM 的英文 TXT、Mac 换行、弯引号、英式语言选择、误选富文本后的恢复和旧识别结果迟到。两种引擎的界面测试注入相同的转写结果，可重复指定误识别的位置。

真实音频测试使用 Chromium 虚拟麦克风和本机 Whisper。两页英式合成音频在 `tests/fixtures/english-april-two-pages.wav`，包括故意读错的 April、换页停顿和第二页的 Well done。默认运行 `node --test tests/local-browser.test.js` 可复跑这一场景。Safari 的实际麦克风权限和真人口音需在演讲设备上确认。

## 复跑

核心：

```sh
npm test
```

先运行 `python3 server.py --no-open`，然后运行服务与浏览器测试（需要安装 Playwright 的开发环境）：

```sh
python3 -m unittest discover -s tests -p '*_test.py' -v
node --test tests/browser.test.js
TEST_BROWSER=webkit node --test tests/browser.test.js
TEST_AUDIO_CASE=repeated node --test tests/local-browser.test.js
TEST_AUDIO_CASE=natural node --test tests/local-browser.test.js
TEST_AUDIO_WAV=/absolute/path/english.wav node --test tests/local-browser.test.js
TEST_AUDIO_WAV=/absolute/path/chinese.wav TEST_AUDIO_LANGUAGE=zh node --test tests/local-browser.test.js
```

真实音频测试应逐个运行，避免争用一个本机模型。输入 WAV 为单声道 16-bit PCM，建议 16 kHz，在语音末尾保留 1–2 秒静音以触发句段结束。

## 准确度边界

音频测试使用合成语音，没有使用用户的真实麦克风或个人录音；原稿的导入与数字、缩写检查见后文。这些测试证明默认离线识别到页面跟随的链路能运行，不代表所有口音、噪声、麦克风、技术词、缩写或数字读法都能完全识别。实际使用前请选好输入设备和语言，用自己的稿子试读一段；跟丢时可点击词语或按 R 校正。

浏览器在线识别保留作为可选模式，其识别服务由浏览器厂商提供，不能保证网络与服务可用性。本机 Whisper 模式不依赖该服务，模型安装后不需要联网。

## Arcadia 原稿与较快语速

本次提取了 `Arcadia_GIST_AM_Compass_Rev_Dec9f.txt` 的 11 页实际口播文字。通过完整文件导入测试核对了页数、分页、原文末句，并测试了原稿里的数字和缩写读法。新增的 `tests/spoken.test.js` 检查了原稿中全部数字字面值的整读和逐位读法，包括小数、K 和百分数。不同数值的负例也有覆盖。

实际音频测试使用约 210 词/分钟的数字句和约 195 词/分钟的 WMMA 句。两个测试均导入完整 TXT，定位到相应页句，使用虚拟麦克风、本机模型和正常页面入口。快速模式能通过后文恢复跟随并进入下一句。精确模式也完成了数字句测试。快速模式仍把部分 1.408 识别成 1.48，这体现了转写准确度的限制。数字归一化保持两者不同，恢复依靠当前句内的后续匹配短语。

性能测试使用同一段以 240 词/分钟合成的普通英文音频。旧版首次高亮响应约 1.09 秒，新版约 0.58 秒。可见高亮变化的中位间隔约从 0.81 秒降为 0.25 秒。这个间隔描述页面更新频率，逐词从发音到显示的延迟还会受识别结果修订影响。

前后结果在 `test-results/latency-before.json` 与 `test-results/latency-after.json`。原稿音频测试的转写结果在 `test-results/arcadia-numbers.json`、`arcadia-acronyms.json` 和 `arcadia-numbers-accurate.json`。通过环境变量 `TEST_AUDIO_WAV` 运行 `tests/arcadia-browser.test.js` 可重放实际音频，不设置音频时运行可重复的数字读法转写测试。

## 人名与自定义术语

新增可保存的「稿中写法 = 读法 | 常见误识别」配置。核心回归覆盖中文姓名对应拼音、连写和近似拼写，显示位置保留原稿偏移；不同姓名不会模糊合并，重复姓名仍按出现位置跟随，优先匹配更长的完整姓名，格式错误和别名冲突会提示。词表测试覆盖普通首字母大写人名、中文姓名、读法优先、切句后清除旧词表和长度上限。Chromium、WebKit 覆盖设置保存、刷新后使用、跟读定位和冲突提示。

`tests/fixtures/english-name.wav` 为 macOS Samantha 合成的 “My name is Lee Yao.”，测试稿为 “My name is 李瑶. Welcome everyone.”，配置中文名与拼音读法后，经真实本机 Whisper 和页面匹配，确认进入 Welcome 并在静音后保持位置，不会读到后面。复跑：`TEST_AUDIO_CASE=name node --test tests/local-browser.test.js`。没有使用用户的真人录音，本轮不声称已验证用户本人的发音或所有姓名。

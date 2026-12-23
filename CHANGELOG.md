# 版本记录

## 0.3.16 — 2026-12-23

- 本次合并的修复与改动见 [发布说明](https://github.com/TUNTIANHAMMA-2/maimemo-keyboard-helper/releases/tag/v0.3.16)。

## 0.3.15 — 2026-12-23

- 本次合并的修复与改动见 [发布说明](https://github.com/TUNTIANHAMMA-2/maimemo-keyboard-helper/releases/tag/v0.3.15)。

## 0.3.14 — 2026-12-22

- 本次合并的修复与改动见 [发布说明](https://github.com/TUNTIANHAMMA-2/maimemo-keyboard-helper/releases/tag/v0.3.14)。

## 0.3.13 — 2026-11-26

- 本次合并的修复与改动见 [发布说明](https://github.com/TUNTIANHAMMA-2/maimemo-keyboard-helper/releases/tag/v0.3.13)。

## 0.3.12 — 2026-11-26

- 本次合并的修复与改动见 [发布说明](https://github.com/TUNTIANHAMMA-2/maimemo-keyboard-helper/releases/tag/v0.3.12)。

## 0.3.11 — 2026-11-23

- 本次合并的修复与改动见 [发布说明](https://github.com/TUNTIANHAMMA-2/maimemo-keyboard-helper/releases/tag/v0.3.11)。

## 0.3.10 — 2026-11-16

- 本次合并的修复与改动见 [发布说明](https://github.com/TUNTIANHAMMA-2/maimemo-keyboard-helper/releases/tag/v0.3.10)。

## 0.3.9 — 2026-11-16

- 本次合并的修复与改动见 [发布说明](https://github.com/TUNTIANHAMMA-2/maimemo-keyboard-helper/releases/tag/v0.3.9)。

## 0.3.8 — 2026-11-05

- 本次合并的修复与改动见 [发布说明](https://github.com/TUNTIANHAMMA-2/maimemo-keyboard-helper/releases/tag/v0.3.8)。

## 0.3.7 — 2026-11-03

- 本次合并的修复与改动见 [发布说明](https://github.com/TUNTIANHAMMA-2/maimemo-keyboard-helper/releases/tag/v0.3.7)。

## 0.3.6 — 2026-11-01

- 本次合并的修复与改动见 [发布说明](https://github.com/TUNTIANHAMMA-2/maimemo-keyboard-helper/releases/tag/v0.3.6)。

## 0.3.5 — 2026-11-01

- 本次合并的修复与改动见 [发布说明](https://github.com/TUNTIANHAMMA-2/maimemo-keyboard-helper/releases/tag/v0.3.5)。

## 0.3.4 — 2026-10-31

- 三色按钮在回忆和释义界面保持常驻，未显示答案时禁用；点击时重新查找当前网页原生控件，避免旧按钮误触发。
- 关闭三色按钮后，返回、时长与词计数收回左侧预留空位；窄屏同步调整，保持揭晓前后位置稳定。
- 弹窗可直接录制、校验和保存五个快捷键，支持清空、撤销本项编辑、填入默认值；其他开关更新不会丢失未保存的快捷键。
- 弹窗增加三色按钮、阅读卡片、玻璃模式、自动进入、窗口净化、隐藏提示等常用设置，以及重新读取设置和重新应用页面。
- 增加设置失败重试、未连接页面提示、完整设置入口的失败处理；保留原配色和权限范围。
- 补充双 API 和真实 Chromium 扩展回归，验证常驻控件坐标、弹窗存储与学习页同步、页面重新应用。

## 0.3.3 — 2026-10-30

- 撤销右侧蓝紫渐变，恢复 0.3.1 的表面底色配置，使用均匀的白灰／深灰蓝背景。
- 保留左侧青色渐变，以及 0.3.2 的真实背景折射、玻璃模式和位置稳定修正。

## 0.3.2 — 2026-10-30

- 修正 Chrome 中玻璃滤镜未采样到真实背景的问题；复用真实库的 SVG，将位移应用于面板的背景采样，正文不参与滤镜。
- 移除双层模糊和 12% 折射层透明度限制，提高背景通透度，并保持单词和操作控件的位置稳定。
- 新增完整玻璃、跟随系统、纯色三种模式，默认完整玻璃，避免系统报告降低透明度时直接隐藏用户要求的效果。
- 增加原生 Chrome for Testing 的像素回归，验证背景边界实际位移、前景清晰和面板外区域不变。
- 保留 v0.3.1 的发布与许可证记录。

## 0.3.1 — 2026-10-30

- 增加 Chrome / Edge Chromium 构建，保留 Firefox / Zen 版本；设置和运行时操作支持 `browser` 与 `chrome` API。
- 共用源代码，生成独立清单、安装目录和 ZIP；打包改用 Node 标准库，移除 PowerShell 依赖。
- 增加双清单权限检查、Chrome API 模拟回归和真实 Chromium 扩展载入测试。
- 补充锁文件、MIT License、构建脚本和第三方资源说明。

## 0.3.0 — 2026-10-30

- 接入指定的 `liquid-glass-react@1.1.1`，以本地组件包替换新拟态效果；React 只管理自有背景层。
- 官网图标恢复原貌，移除额外背景、内边距、圆角和阴影。
- 处理玻璃透明度、暗色对比度、降低透明度模式和边框尺寸过渡。

## 0.2.x — 开发迭代

- 整合两个用户脚本，增加自动进入、公测说明处理和学习页净化。
- 统一设置、可配置快捷键、原生事件去重、输入和 IME 保护。
- 三色按钮及快捷键提示、明暗主题、全高宽屏与窄屏布局。
- 左侧导航、稳定的单词和音标位置、青色渐变、易读字体与左侧记忆历史。

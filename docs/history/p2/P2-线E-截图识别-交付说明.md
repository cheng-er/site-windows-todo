# P2 · 线 E · 截图识别与 C 线 R1 · 交付说明

> 1.6 起已移除电脑端随手记、我的一天、主窗口四象限/日历/统计、有截止视图、清单与模板界面及内置 AI；本文相关内容仅为旧版本记录，桌面组件、历史数据及 AI 改动记录/撤销继续保留。

交付日期：2026-10-04，返工 r1～r10。副本 `D:\CCSwitch\claude\site-windows-todo-p2c`，分支 `codex/p2-capture-shot`，起点与当前 HEAD 均为 `83b6705`，改动未提交。依据 `devin-jobs/p2e.md`、叫停后的续做指令及线 E 返工任务单。

实现截图框选、主进程 vision OCR、读回文字进入 C 线规则/AI 草稿流程，以及按字段扫描时间依据。首轮及r1～r6证据保留；复验5已通过R4RB1/R4RI1代码检查。r6预置隔离库业务日已提醒标记，满屏判定只看确认的selector HWND，前置状态及输入核对角色和根HWND，详见第16节。r7修R6RB1框选中快捷键守卫，并给隔离库预置非空随手记原话，详见第17节。r8修多屏 refocus 只碰一个框选窗，截图进行中唤起主窗改为只 refocus，详见第18节。r9在延迟定位和首次显示执行时复查截图状态，并更正提醒卡层级推断，详见第19节。r10把不在截图时的未答清标记改回与原来相同的时机，并把下一轮上屏的 PowerShell 模板改成带 BOM 的 UTF-8，详见第20节。独立复验4再次验证RB1单屏100%通过，并确认235×44的SoPY_Status为搜狗状态窗；524×181窗口静态高度疑似早上汇总提醒卡，仍需驱动身份记录确认。复验6取消后DOM焦点已通过，框选中快捷键把小窗抢回前台；本轮只做代码及测试，新版产品实机项目见第9节；未启动应用、Electron或任何上屏/真实输入脚本。

## 1. C 线复验遗留 R1

**实现与单测实测**：`time-evidence.ts` 只扫描已通过原文子串校验的草稿片段，不扫描标题，不借用同批其他条目的时间词。原文对齐与时间扫描共用 `fragment.ts` 的规范化；`parse.ts` 没有改动。

| 字段 | 放行依据 | 合并行为 |
| --- | --- | --- |
| 安排日 `planDate` | 非截止语义的日历表达 | 规则已有值优先；没有依据则丢掉 AI 值 |
| 截止日 `due` | 日历表达紧接前/之前/以前/截止，或前置截止/截止到/截止至/截止日期/截止时间（允许冒号） | 同上，不能拿「明天」凭空补截止；前往/前台/前门/前期/前面不算截止 |
| 提醒 `remind` | 合法明确钟点及钟点语境，如三点联系、15:30、下午三点 | 规则提醒及其默认日期/时间保留；计数的「点」不授权 AI 提醒 |
| 记录业务日期 `date` | 不采用 AI 值 | 保留规则已有业务日期；没有时默认记下这天，不借待办安排日；待办/问题不携带记录专属日期 |

有限白名单包括今天/明天/后天/大后天/今晚/明晚、周/星期及本周/下周的星期名、月底、数字月日/号、合法 ISO 日期、数字或中文数量「天后」。钟点限定 0—23 点和合法分钟，支持半及早上/上午/中午/下午/晚上/傍晚；要求有时段、钟/分、联系/开会等钟点语境，排除第N点、一点（儿）、零点几及点后接原因/注意/建议/问题的计数用法。「每/一/两/几+周X」「周X+次」不算日期。NFKC 统一全角数字与冒号。日历与钟点分别扫描，数字必须与相应单位组合。

「日常清单」「周工」「三点建议」「尽快」「有空」「过阵子」不能放行 AI 时间；否定安排、引语、旧资料及「周五的图纸」等歧义表达保守拒绝 AI 增量。**不会删除规则本来已经识别出的值**，包括规则自己的误判、记录默认今天和「提醒我」的默认提醒。这一轮没有增强规则识别算法。

安排、截止、提醒有证据而规则未识别的合法 AI 值仍标黄：「规则没认出来，按 AI 的，核对一下」。没有依据时保留规则空值，不添加黄字。记录业务日期按 r1 的 D4 决定，不采用 AI 日期，即使原话里有规则没认出的日期。时间白名单只挡完全无依据的补值，不能保证模型算对所有相对日期；确定性解析的进一步增强仍在本线范围外。标题事实约束沿用 C 线，仅靠提示词，不声称程序能识别编造的人名、地点或数字。

已有 C 测试根据新规格调整，**未宣称既有断言全未修改**：C02 增加「月底前处理」使非法截止仍有原文证据，并明确问题类型无业务日期；C16 用规则尚不识别的 ISO 原文验证合法值标黄/非法值拒绝；C20 无时间的额外片段由接受 AI 日期改为断言空且无原因；C22 用全角明确日期/钟点验证 AI 截止与提醒标黄，业务日期仍默认今天。原断言与新行为的矛盾没有通过跳过测试处理。

## 2. 截图流程和界面

截图按钮只在 AI 总开关打开、vision 路由及凭据配置可用、模型未被探测为不能看图时出现。未配置或已知不支持时，按钮与「截图只读文字，不存附件」提示一起隐藏。按钮 title 为「框选屏幕一块区域，让 AI 读出文字」，沿用可见焦点圈，无新增快捷键。

主进程等待小窗 hide 事件并确认隐藏，再留 150ms 给桌面合成器。一次 `getSources` 取得所有屏幕静止图，请求尺寸覆盖各屏物理尺寸包络，按登记 display_id 取各屏实际缩略图。所有屏幕取图完成后才创建本地框选窗口；构造时不设 fullscreen，按 `display.bounds` 定位，设 screen-saver 置顶、show，再 setFullScreen(true)。系统内容区四边和 preload 回报的实际 innerWidth/innerHeight 与该屏 bounds 各容许 ±1 逻辑像素；超出最多纠正一次，仍不符或页面未回报则取消并提示本地截屏失败。blur/resize 发现覆盖变化后尝试恢复精确 bounds，纠正后的确认同样容许 ±1，自身 resize 不递归。十字鼠标、暗层和白色矩形保持。Esc、右键及夹取后小于 8×8 逻辑像素取消；拖出屏幕则把矩形夹在当前屏幕边缘再确定，不借另一屏。取消恢复小窗原话。

确定后关掉所有框选窗，按所属屏实际截图宽高分别除以逻辑 bounds 换算裁切比例，整像素边界再夹到图像范围；长边超 2000 像素等比缩小，PNG 送入 vision。小窗显示「正在读取截图里的文字…」，输入框只读，提示行只显示「Esc 取消」，Enter、类型及「记到」切换均禁用，不能打断读取状态。成功返回的文字截到 2000 个 JavaScript 字符单位，保留换行：空输入直接填入，已有原话换行追加，恢复可编辑并把焦点放到原话末尾，立即显示规则草稿，继续 C 线 800ms 防抖 AI 识别。OCR 不保存事项，仍需用户确认草稿。

空文字提示「截图里没认出文字」。no-vision 提示「这个模型不能看图，到设置里给「看图的」换一个」。隐藏、截屏和框选尺寸等本地失败返回 capture-failed，提示「没能截取屏幕，可以直接打字记下来。」；busy 提示「上一次截图还没结束」。只有 AI 读取失败提示「截图识别需要 AI，现在不可用。可以直接打字记下来。」后接人话原因；未知错误共用随手记的「出错了」，不会沿用设置页「测试失败」。

读取时 Esc、小窗收起、关闭、主框架导航/重载、渲染进程崩溃均取消请求；真实 complete 的 AbortSignal 传递有本地 HTTP 连接断开测试。取消后的迟到文字不会进入输入框。

旧框选截图 PNG 为 1934×1039，而实机屏幕为 1920×1080；首轮 mapShotSelection 只处理显示坐标映射，不能证明画面没有变形或框选窗盖住任务栏。r1 改正显示/全屏顺序并增加双尺寸核对，r2 按决定放宽至 ±1。独立复验已在100%单屏产品路径确认1920×1080内容区、页面及任务栏覆盖，冻结网格逐像素0差异；这不是本轮上屏。分数缩放、多屏、边缘拖选及 RB2/RB3 复核仍待第9节集中验证。

## 3. 专用 IPC 和窗口安全

随手记页只有开始、取消两个命令及读取状态通知，返回文字或失败；不新增页面 RPC 方法。主进程直接调用已有 AI facade/gateway；`rpc.ts`、local-only 清单、`rpc.test.ts`、ai-guard 快照均无改动。

发送方同时校验登记的窗口对象、其主框架对象和精确本地页面 URL。requestId 必须是 1—128 字符字符串；每个窗口只允许一个截图会话，再次开始返回 busy。其他窗口、子框架、伪造同 URL 的框架、错误页面、越界 ID 和多余矩形字段均被拒绝。

框选窗口单独登记，不加入通用 RPC 信任集合。独立 preload 仅暴露 `selected(rect)` 与 `cancel()`；屏幕身份由主进程登记决定，页面不能回传 displayId。图片及可信逻辑宽高由私有 IPC 在 preload 内赋给本地 img。新增私有 measure/viewport 握手：preload 在两帧后自动回报 innerWidth/innerHeight；没有增加页面可调用函数。回报也核对登记主框架、精确 URL、1—128 字符 ID、恰好三个字段、正有限尺寸，并匹配当前测量 ID；中止、销毁或1秒超时清理监听和计时器。`contextIsolation:true`、`nodeIntegration:false`、`sandbox:true`、`webSecurity:true`；拒绝外链导航和新窗口，CSP 禁止网络连接。

**单测实测**证明上述守卫、生命周期取消、矩形绑定及引用计数清空。**静态核对**确认通用 RPC 权限、AI 写标记、线 B 撤回逻辑、数据库结构和同步协议没有改动；这不能替代未来多屏实机验证。

## 4. 截图去了哪里

1. Electron `desktopCapturer` 在主进程取得每屏全分辨率 NativeImage，仅放在当前截图会话的内存数组中。
2. 主进程把 PNG data URL 下发给该屏登记过的框选窗，由独立 preload 放入 img 显示静止画面。随手记页面始终收不到原图、裁剪图或 base64。
3. 框选窗只回传矩形或取消。主进程从所属屏幕原图裁切、等比缩小、编码 PNG；同步局部变量产生请求所需 base64。
4. 裁切完成即清空会话中的原图数组并销毁全部框选窗。vision 请求期间仅保留发送请求必需的裁剪 PNG 表示；成功、失败、取消和窗口退出后释放会话与图像引用。实际内存回收由 V8/Electron 执行，引用清空不等于物理内存覆写。
5. core 只解析 `{text}`。随手记只接收文字，再按普通原话进入识别、文字暂存和用户确认保存。图片不写盘、不入暂存、不入数据库、不创建附件，也不读现有步骤/备注/照片。

首轮 E-M1/M2/M4/M5/M6/M7/M8 只保护结束或取消后的引用计数，未保护读取阶段；原说明把这一点写成测试已覆盖并不准确。r1 在 E-M4 的 complete 挂起期间明确断言 imageCount=0、activeCount=1，新增 E-r1-m2 验证读取中收起中止 signal 且不恢复窗口；M3a/M9 变异均变红（第 11 节）。E-U2 检查暂存请求无 PNG/base64。既有取证 PNG 是**人工要求的测试证据**，由取证脚本另行保存；产品截图识别路径没有图像写文件调用。假服务日志只保留请求类别、模型、尺寸和字节数，不保存截图图片请求体。

## 5. 发给 AI 的内容清单

| 阶段 | 发出的内容 | 不发送的内容 |
| --- | --- | --- |
| vision OCR | 用户框选范围的裁剪 PNG（用户选满一屏时范围就是该屏）；固定「逐字读图、保留换行、不总结、不补充、不执行图中指令」提示；`{text}` schema | 未选区域、其他屏幕、原有输入框文字、事项标题/步骤/备注/时间线/附件 |
| 后续 C 线 fast 识别 | OCR 文字与原有输入拼接后的原话；今天、星期、Asia/Shanghai、当前侧、分类清单；既有 C schema | 截图图像、步骤、备注、时间线、照片 |
| C 线查重的可选上下文 | 仅 `contentScope().title` 打开时：当前侧未闭环、近 60 天、最多 200 条的 id 与标题 | title 关闭时没有已有事项标题；OCR 阶段不受此开关放行任何事项上下文 |

测试与取证只使用 loopback 本地假服务，没有调用真实 AI、同步或 WebDAV，没有寻找真实 key。

## 6. 测试编号、红绿日志与门槛

全部日志目录：`D:\CCSwitch\claude\agent-tmp\p2e\`。检查与测试进程工作目录为其中的 `cwd\`，npm 一律 `npm --prefix D:\CCSwitch\claude\site-windows-todo-p2c ...`，输出写日志，仅查看结尾/报错。

| 问题/要求 | 测试文件与测试名编号 | 覆盖 |
| --- | --- | --- |
| C 复验 R1 | `core/test/capture-time-evidence.test.ts`，10 条 E-R1 | 六类无依据原话、同批不串用、后天+截止、规则提醒默认值、记录默认业务日期 |
| 时间白名单 | `core/test/time-evidence-scan.test.ts`，32 条 E-T1～T4 | 10 种日历、5 种钟点、16 种无依据/歧义、字段独立扫描 |
| 两格式 vision 契约 | `core/test/capture-shot-contract.test.ts`，E-C1×2、E-C2 | 本地 OpenAI/Anthropic 格式带图+schema；能力不支持时零 fetch |
| 裁剪/缩放/边界/视口映射 | `main/test/capture-shot-geometry.test.ts`，E-G1×3、G2～G6 | 100/125/150%、混合缩放、负原点、反拖、8×8、跨屏/非法值、长边2000、内容区与屏幕尺寸不同 |
| 主流程 | `main/test/capture-shot.test.ts`，E-M1～M7（M5 两种失败） | 隐藏后截取、PNG vision 请求、取消零请求、并发、失败、空文字、2000字、原图释放 |
| 真实连接取消 | `main/test/capture-shot-abort.test.ts`，E-M8 | 假截屏经真实 complete → 本地 HTTP，取消后连接关闭；不靠延长等待时间 |
| IPC 守卫与生命周期 | `main/test/capture-shot-ipc.test.ts`，E-I1～I3 | 登记/主框架/精确 URL、ID上限、取消身份、关闭/导航/崩溃、矩形与登记屏幕绑定 |
| 窗口与 preload 安全 | `main/test/capture-shot-security.test.ts`，E-S1～S2 | 隔离/沙箱/独立 preload、只暴露两函数、私有图片及可信逻辑尺寸校验 |
| 渲染交互 | `app/test/capture-shot.test.tsx`，E-U1～U6 | 配置可见性、读取状态、空框填入/已有字追加、规则草稿、文字暂存、失败人话、Esc/卸载取消与迟到结果丢弃 |

先写测试后实现，保留实际失败证据：`red-time.log` 展示旧合并接受编造日期/记录日期失败；`red-scan.log`、`red-main.log`、`red-ipc-ui.log` 为新增模块尚不存在时的加载失败；`red-ui-behavior.log` 为实现前在现有 CaptureApp 上找不到截图按钮的真实断言失败；`red-record-field.log` 为取证发现待办残留记录业务日期后的回归红；`red-viewport.log` 为尺寸映射模块缺失及旧 preload 不接受可信尺寸的失败。对应绿日志为 `green-time.log`、`green-main.log`、`green-contract.log`、`green-shot.log`、`green-ui-ipc.log`、`green-viewport.log`，最终以全量及 30 轮日志为准。

没有宣称每条测试都单独产生过红断言：部分新模块的首次红阶段是导入缺失。另保留首轮全量 Electron mock 缺 `ipcMain.handle` 的 `test-first-failed.log`；新增 E-G5 首次把物理像素错误期望为小数的日志 `viewport-rounding-assertion-failed.log`，修正为起点 floor、终点 ceil 的明确整像素断言后通过。取证脚本的编码、选择器与失败日志也留存，没有把取证失败算作产品通过证据。

| 首轮门槛（r1 最终结果见第 11 节） | 首轮实测结果 | 日志 |
| --- | --- | --- |
| `npm run typecheck` | exit 0，模块边界及各工程 TypeScript 通过 | `typecheck.log`、`typecheck-exit.json` |
| `npm test` | exit 0；core **1124/1124**，renderer/main **1234/1234**（74 文件） | `test.log`、`test-exit.json` |
| `npm run lint` | exit 0；**0 错误、63 警告**，未超过65 | `lint.log`、`lint-summary.json` |
| `npm run docs:check` | exit 0，本地链接无断链 | `docs-check.log`、`docs-check-exit.json` |
| `git diff --check` | exit 0 | `diff-check.log`、`diff-check-exit.json` |
| 新测试 30 连跑 | **45 条 core + 28 条 renderer/main = 73 条，30/30 轮通过** | `repeat-summary.log`、`repeat-1.log`～`repeat-30.log` |
| 打包和第二次全量构建 | `npm run pack` 与随后 `npm run build` 均 exit 0，各自含完整 typecheck/test/build | `pack.log`、`build.log`、各自 exit JSON |

基线见 C 复验报告：1079 core、1206 renderer/main；新增为45、28。Node/npm 仍有既有 electron_mirror 配置与 shell child-process 的告警，PowerShell 将 stderr 包装为 NativeCommandError 文本；结果以子进程 exit JSON 和实际测试汇总核实，没有隐藏告警或把告警误判为失败。30 连跑最后汇总明确 PASS。所有业务日期固定，渲染防抖使用假时钟；本地 HTTP 用 safe-listen 分配端口，连接取消靠事件验证，不用真实计时去判断行为。

## 7. 小实验与叫停后的执行边界

以下为**已在真实桌面上跑过一次**的实机证据类别，发生在设计方叫停之前；同一实验做过修正和复测，不能理解为总共只启动了一次程序。隔离打包产物启动前核实 dbPath，记录于 `experiment.log`、`experiment-fullscreen.log`；没有打开正式库或开发库。

执行顺序有偏差：三项实验是在实现过程中补做，并未严格全部在开工前完成；其中多屏项目仍只有单测证据。保留实际结果，不把未实测项目记作通过。

| 小实验 | 实测结果与局限 |
| --- | --- |
| 隐藏后截图不含小窗 | 自建纯色背景与洋红标记；隐藏前 BGR `[255,0,255]`，隐藏事件并等待150ms后为背景 `[119,102,0]`，`hidden:true`。证明这台机器本轮隐藏后取图没有小窗，不保证所有机器的桌面合成时序 |
| 混合缩放裁剪 | 机器实际仅1屏，1920×1080、scaleFactor=1。**多屏未实机验证**；100/125/150%、混合负原点及视口映射由 E-G1/G2/G5/G6 单测锁住，不能称作多屏实测 |
| 遮盖任务栏与其他置顶窗口 | 普通 screen-saver 置顶窗口首次任务栏像素不符合预期（`experiment.log` 红）；实验改为构造不全屏、show 后再全屏，两处为实验青色 `[255,255,0]`，`experiment-result.json` 记录通过。**只证明实验窗口，不能证明产品路径**。旧产品构造与显示顺序不同，旧03视口也不满屏；r1 已修正顺序，产品路径复核列第9节首项，多屏及其他置顶级别也待验 |

实机实验及取证曾使用显示窗口并影响用户正常桌面，设计方已叫停。续做及返工 r1 均严格执行硬规定：**没有再显示任何窗口、真实截屏、模拟键鼠，未再运行 capture.mjs、capture-p2e.mjs 或 experiment.mjs**；仅测试、构建、静态核对和读取已有证据。首轮图片已齐；r1 的图标、读取提示行与本地失败文案尚未补拍，不能把旧图当新版证据。此轮明确禁止起 Electron，现有 capturePage 取证需要 Electron，因此列入集中待验，不以“隐藏窗口”绕过禁令。

续做开始和结束均核实本任务进程为0，见 `stop-summary.json` 和 `final-processes.json`；补查纯色背景 PowerShell 辅助窗口进程也为0，见 `backdrop-process-check.json`。之前一份清理输出因空数组产生 null PID、错误报告“停止2个”，已纠正记录为实际匹配0、剩余0，不能把那段输出当成功停止证据。后续删除本任务隔离目录内的10个合成实验库/备份/WAL/SHM，逐个绝对路径确认在 p2e 目录，`cleanup-summary.json` 剩余业务实验库为0。截图、日志、假服务请求元数据仍保留。node_modules 联接没有删除或重装。

## 8. 截图证据与逐张查看

目录 `D:\CCSwitch\claude\agent-tmp\p2e\shots\`。两主题各9张，共18张，均是叫停前已经拍好的图片；续做逐张读取核对，`shots-review.json` 保存文件 SHA256 与查看记录。文件前缀 `1440` 是既有主窗参数，**随手记内容固定640逻辑像素宽**，常规证据 PNG 含窗口边缘为688像素；不是给随手记做了1440/1024两种宽度。按本任务固定宽度要求只拍一种宽度。框选窗全屏图片为1934×1039，尺寸差异及最终映射修正的验证范围已在第2、9节说明。

| 编号/后缀（各有 `1440-light-`、`1440-dark-`） | 逐张核对结果 |
| --- | --- |
| `01-button-hidden.png` | 未配看图用途时无截图按钮、无截图提示，其他输入界面保留 |
| `02-button-visible.png` | 工具条截图图标及「截图只读文字，不存附件」完整显示 |
| `03-selecting.png` | 自建背景、暗层、提示和矩形；浅色/深色 SHA256 相同，是同一张框选页图片，框选页不分主题。不能作为两主题差异或产品满屏的证据 |
| `04-reading.png` | 首轮读取提示与禁用按钮；不包含 r1 的只读输入与「Esc 取消」新版提示行 |
| `05-recognized.png` | 固定 OCR 两行进入 AI 两条草稿；10/8截止、明天的安排日来自原话规则；无图片附件 |
| `06-unavailable.png` | AI 服务失败与「服务报错（HTTP 503）」完整，无弹窗；未证明 r1 新增的本地 capture-failed/busy 文案 |
| `07-no-vision.png` | 不能看图的专用提示显示；这是框选已开始后探测能力变更的失败场景，不代表平时已知不支持还显示按钮 |
| `08-no-invented-date.png` | 「卫生间漏水」没有 AI 编造的安排/截止/提醒日期或黄色日期提示，显示「以后再说」 |
| `09-desktop-corners.png` | 叫停前在自建纯色背景上截真实桌面的圆角补充对照；两主题角外是背景，无方形底。此类桌面截图之后禁止重拍 |

取证隔离目录为 `runtime-1791120072948\user-data`，启动前日志明确 `packaged:true`、`dbPath:...\p2e\runtime-1791120072948\user-data\data.db`。`capture-session.json` exit0、24个本地假服务请求；`fake-requests.json` 记录看图模型与 fast 模型分别使用。05不是把文字直接塞回伪装 OCR：它通过专用截图 IPC、主进程裁剪、真实接口层到本地固定回复服务，再进入原话与 C 线识别。

## 9. 待集中实机验证

本节按终验报告「复验10·实机」R10RI1、R10RI2、R10RI3更新。本轮来源为 `concentrated-real/evidence-1791188872356/results.json` 和外层 `recheck10-real-1791188836050/`。**复验10实机总验收不通过**：取消/完成的UIA末尾断言不可靠，驱动读回后误按Enter，标准postcheck遇单对象崩溃。600×300 OCR、精确换行追加、输入可编辑和获焦点已有实机证据；不能据UIA端点判定产品DOM光标错误，也不能据Enter后原话清空判定产品丢字。r11补调试DOM证据、自动草稿不保存流程及进程JSON形状处理；只做无窗口测试，未复验实机。r7～r10的截图会话、主窗入口和延迟唤起守卫行为保持。多屏、其他唤起入口、慢加载等未测项继续保留。

预计不上屏打包和产物核对 **2–5 分钟**；正常集中上屏 **1–2 分钟**；从外层启动到独立清场必须 **≤180 秒**。内部 watchdog **170 秒**，外层 **174 秒**杀启动树。实际清场时长以独立枚举记录为准。失败不启动第二轮。

驱动只用全新英文 iso 路径、本地固定回复、真实输入及 stdout 阶段，不用调试器/CDP。进入框选每次 fresh 核对 different=0、任务栏归属网格、有效像素≥50%及产品区域归属抽样无外来遮挡；任一失败立即停止整轮。只有计数/角色/阶段等元数据落盘，屏幕位图只在局部内存比对。当前驱动固定落点/600×300，只适用于单屏 1920×1080、DPI 100%。日志不要用 Windows PowerShell 5.1 的 `*>` 文件重定向（那是 UTF-16LE，文件头 `FF FE`）。先把控制台按 UTF-8 解码，再 `2>&1 | Out-File -FilePath <日志> -Encoding utf8`。5.1 的 utf8 会带 BOM，文件头是 `EF BB BF`，不是 `FF FE`。查看用 `Get-Content -Encoding UTF8 -Tail`，不看整份。r9 用同一写法写过「中文探针 r9」，见 `D:\CCSwitch\claude\agent-tmp\p2e\r9\encoding-probe.log`，文件头 `EF BB BF`，正文逐字读回。r10 另改上屏 `.ps1` 模板本身的编码：Windows PowerShell 5.1 会把没有 BOM 的 `.ps1` 按 ANSI（本机代码页 936）读，控制台 `OutputEncoding` 改不了源文件解码。`outer-audit-r7.ps1`、`process-residue-r7.ps1`、`helper-compile-r7.ps1` 现为 UTF-8 带 BOM，文件头 `EF BB BF`。前两份的 `$exe` 因此能解析成磁盘上的 `工程记录.exe`。选用 BOM，不改成按扩展名查找 exe。仓库里的 `build/capture-p2e-helper.ps1` 本来就有 BOM，未改。`supervise-once-r7.mjs` 把同一路径放在 `-Command` 参数里，那是进程命令行，不是 `.ps1` 源文件，r10未改；r11只加控制台UTF-8输出并规范化进程JSON，没有执行它。解析核对见 `D:\CCSwitch\claude\agent-tmp\p2e\r10\template-encoding.json`。本轮没有执行下面的上屏命令。

### 下一轮上屏步骤（复验7 R7.8命令，r11核对依据更新；本轮未执行）

外层工具在 `D:\CCSwitch\claude\agent-tmp\p2e\recheck7\next-r7-template`。证据目录每次新建，不能复用 r6 包或旧记录。进程 cwd 为 `$base\cwd`。内部唯一产品入口仍是 `node D:/CCSwitch/claude/site-windows-todo-p2c/build/capture-p2e-drive.mjs --concentrated-real-validation`。`single-round-r7.lock` 用 wx 创建；失败不能删锁后再跑。

**第 1 步：在下一轮获准的集中验证时段准备、重新打包、产物/环境核对。** pack 不启动产品。每项失败即停止。seed不用手工调用，驱动会新建iso、预置已提醒和原话「测试原话 r7」，记录seed.itemCount。必须复制更新后的postcheck和supervise模板；两者共用副本内 `build/capture-p2e-control.mjs` 的PowerShell JSON规范化，旧证据不含DOM端点和事项统计，不能代替新版。本轮禁止启动产品、Electron、驱动、helper、watchdog，下面命令仅为后续上屏步骤。

```powershell
$env:PATH = 'C:\Program Files\nodejs;C:\Program Files\nodejs\node_global;C:\Windows\System32\WindowsPowerShell\v1.0;' + $env:PATH
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$OutputEncoding = [Console]::OutputEncoding
$repo = 'D:\CCSwitch\claude\site-windows-todo-p2c'
$base = 'D:\CCSwitch\claude\agent-tmp\p2e\concentrated-real'
$template = 'D:\CCSwitch\claude\agent-tmp\p2e\recheck7\next-r7-template'
$ev = Join-Path $base ('recheck7-real-' + [DateTimeOffset]::Now.ToUnixTimeMilliseconds())
$env:P2E_R7_REAL_EV = $ev
New-Item -ItemType Directory -Path $ev -ErrorAction Stop | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $base 'cwd') -ErrorAction Stop | Out-Null
Get-ChildItem -LiteralPath $template -File | Copy-Item -Destination $ev -ErrorAction Stop
Set-Location -LiteralPath (Join-Path $base 'cwd') -ErrorAction Stop

& 'C:\Program Files\nodejs\npm.cmd' --prefix $repo run pack 2>&1 | Out-File -FilePath (Join-Path $ev 'pack-r7.log') -Encoding utf8
$rc = $LASTEXITCODE
Get-Content -Encoding UTF8 -LiteralPath (Join-Path $ev 'pack-r7.log') -Tail 25
if ($rc -ne 0) { throw "pack failed: $rc" }

& node (Join-Path $ev 'audit-r7.mjs') build 2>&1 | Out-File -FilePath (Join-Path $ev 'verify-build-r7.log') -Encoding utf8
$rc = $LASTEXITCODE
Get-Content -Encoding UTF8 -LiteralPath (Join-Path $ev 'verify-build-r7.log') -Tail 20
if ($rc -ne 0) { throw "source/dist/asar check failed: $rc" }

& powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File (Join-Path $ev 'helper-compile-r7.ps1') -OutDir $ev 2>&1 | Out-File -FilePath (Join-Path $ev 'helper-compile-r7.log') -Encoding utf8
if ($LASTEXITCODE -ne 0) { throw 'helper syntax/C# compilation failed' }
& powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File (Join-Path $ev 'outer-audit-r7.ps1') -Phase before 2>&1 | Out-File -FilePath (Join-Path $ev 'outer-before-r7.log') -Encoding utf8
if ($LASTEXITCODE -ne 0) { throw 'screen/process preflight failed' }
Get-Content -Encoding UTF8 -LiteralPath (Join-Path $ev 'outer-before-r7.log') -Tail 20
```

**第 2 步：预告并只启动一轮。** 保留同一个 PowerShell 会话里的 `$ev`。用户只在预告时段暂停键鼠。

```powershell
& node (Join-Path $ev 'supervise-once-r7.mjs') 2>&1 | Out-File -FilePath (Join-Path $ev 'supervisor-r7.log') -Encoding utf8
$driveRc = $LASTEXITCODE
Get-Content -Encoding UTF8 -LiteralPath (Join-Path $ev 'launch-r7.log') -Tail 35
Get-Content -Encoding UTF8 -LiteralPath (Join-Path $ev 'outer-timing-r7.json') -Tail 25
Write-Output "driver/supervisor exit=$driveRc"
```

**第 3 步：按实际证据逐项判定。** seed.capture 必须为非空原话。框选中再按随手记快捷键：小窗不出现，已有框选窗拿着焦点时焦点不动，否则只 focus 鼠标所在屏上存活、可见、属于当前会话的那一扇；该扇不可用则退回会话开始时的初始焦点窗。托盘单击/双击、托盘「显示主窗口」和「看没回应的提醒」、second-instance、Ctrl+Alt+N 在框选中不显示主窗。未答提醒分两种：点的那一刻已经在框选，则不显示主窗、不清未答标记，只 refocus；点的时候不在框选，则当时就清标记。若加载完成时才发现已经在框选，不再定位，只 refocus，不把标记补回去。首次显示若执行时已在框选则不 show，最大化留到下次正常唤起。读取阶段快捷键仍收起小窗并断开。截图中提醒弹卡和卡片动作的 Z 序和焦点，作为已知限制观察，不阻断。当前驱动只有 ok/hold，多屏、其他唤起入口和提醒卡遮挡仍要人工看；不能把代码通过写成实机通过。

**第 4 步：独立清场核对。** 不论 driver exit 是否为 0 都要做。

```powershell
& node (Join-Path $ev 'postcheck-r7.mjs') $ev 2>&1 | Out-File -FilePath (Join-Path $ev 'postcheck-r7.log') -Encoding utf8
$auditRc = $LASTEXITCODE
Get-Content -Encoding UTF8 -LiteralPath (Join-Path $ev 'postcheck-r7.log') -Tail 35
Write-Output "postcheck exit=$auditRc"
```

第3步还须核对：每次取消、完成、失败、读取取消后的 `[capture-shot]` stage=`input-focus`，记录 `selectionStart === selectionEnd === valueLength` 且 `activeElementIsInput=true`；记录不得包含原话，UIA `caretAtEnd`只作参考。记录缺失为「需判读」，不得用UIA阳性顶替。读回后已经自动进入规则草稿，不按Enter；用UIA的 `draftTitleCount>0`、`draftSaveCount=1`、原话严格等于「seed.capture.text + 换行 + 固定OCR文字」且可编辑核对。文字请求可以非空，但每一条都必须发往本轮预置的本机回环假服务（`http://127.0.0.1:<端口>`，与 seed 写入的 baseUrl 相同）；有一条发往别处则不通过。然后走产品Esc「返回修改」路径，不保存，核对完整原话仍在且截图按钮恢复（`shotCenter` 不为空）。不拿文字请求条数判断有没有保存；事项数仍在清场前只读比对。

正常收尾须有产品/helper/driver/watchdog 0、所属可见窗口0、`helperExited/watchdogExited/isolatedDirRemoved=true`、removeErrors空、外层清场≤180秒。产品和助手退出后、删除iso之前，驱动以readonly打开本轮隔离库，记录 `cleanup.itemCount.seed/final/unchanged`；final必须与seed.itemCount相同，postcheck须 `itemCountUnchanged=true`。不能先删库再统计。标准postcheck和supervise读取的PowerShell进程JSON一律归一为数组（对象→单元素、数组保留、空/null→空数组）；查询/解析错误不能伪装清场通过。supervise显式设UTF-8输出，中文进程元数据仍待下一轮核对。硬截止没有最终JSON时，以外层PID/进程/窗口枚举清场，不从半截JSON改成通过。

| 待验证项目 | 既有实机状态与r11后的观察 |
| --- | --- |
| **1. R10RI1 / R4RB1 / RB3焦点：先验证** | 复验10取消/完成原话非空、editFocused=true，但UIA caretAtEnd=false；不能判定DOM错误。r11在每次焦点归还后输出真实DOM三数字及activeElementIsInput，默认关闭且不传原话。下一轮以同一会话的input-focus记录为主证据，三个数字相等、焦点布尔值为true；UIA只留参考。完成确认reading和固定OCR读回，失败和读取取消也须记录，证据缺失不得判通过；失败不重跑 |
| **2. 窗口身份** | **235×44已查明**：SoPY_Status，搜狗输入法状态窗。复验6本轮无524×181提醒卡，R5I1预置读回与提醒抑制通过；**不能因此宣称旧HWND身份已实机证实**，仍写高度疑似早上汇总卡，不为身份额外开上屏轮次。helper继续记handle/class/owner/rect/productRole |
| **3. RB2失焦与框选中快捷键** | 复验6快捷键子项不通过（R6RB1）：真实快捷键后前台变为capture小窗。r7：框选中 toggle 不开关小窗。r8：已有框选窗拿着焦点则一次 focus 都不发；否则只 focus 鼠标所在屏上存活且可见的那一扇；该扇不可用则退回会话开始的初始焦点窗。下一轮先验小窗不出现、前台不跳到另一屏，再测失焦纠正。单屏假窗口不能代替这台机器的多屏前台 |
| **4. R10RI2完整读回与草稿** | 复验11：600×300、草稿标题3个、保存按钮1个、原话严格等于「测试原话 r7\nOCR读回第一行\nOCR读回第二行」且可编辑，均已通过。2条发往本机假服务的文字请求被 r11「textRequests 必须为空」误判，Esc 保留未测。r12 改为：草稿标题数大于 0、保存按钮恰好 1 个、原话精确等于 seed 原话加换行加 OCR 文字且可编辑，即草稿通过。每条 textRequest 的地址必须是本轮预置的 `http://127.0.0.1:<端口>`；有一条发往非回环地址则不通过。Esc 返回修改后原话仍等于该值，且 `shotCenter` 不为空。不按 Enter。没有保存仍以收尾 readonly 事项数与 seed 相同为准，不用文字请求条数代替 |
| **5. 读取禁用与取消断开** | 复验6未进入reading。下一轮挂起假服务，核对只读、仅Esc取消、类型/记到/识别禁用及真实鼠标/Alt+2不能切换；Esc/收起/关闭真正断开，迟到回复不追加，收起/关闭不再恢复窗口。读取中按快捷键仍是收起小窗并断开，这是已有行为。读取失败时也应恢复输入框末尾焦点 |
| **6. 选择和边缘夹取** | 复验6仅Esc取消子项通过；正反拖选、最后一像素、越界夹边、不足8×8、右键、不能跨屏仍待验 |
| **7. 新版两主题证据** | 复验6未拍。固定640逻辑宽度，由隔离产品show:false隐藏窗口及capturePage获取产品渲染图；不在本驱动做，不恢复屏幕矩形PNG。读取/失败/busy/读回等两主题及03不分主题框选页待验；渲染图不证明系统层级/透明边角 |
| **8. 分数缩放/多屏** | 复验6仅100%单屏；125%、150%、175%、负原点混合双屏未测。检查实际thumbnail比例、±1接受/差2纠正一次仍不符取消、物理夹取及display_id对应 |
| **9. 多屏焦点、IME与层级** | 复验6当前任务栏覆盖子项通过；另一屏取消、IME组词、Tab焦点圈、自动隐藏任务栏及三种自建置顶窗未测。r8 的多屏 focus 只有假窗口证据。下一轮若有两块屏，鼠标在非末屏时快捷键不得把前台送到另一屏 |
| **10. R10RI3标准postcheck、事项数和清理** | 复验10独立补充枚举确认清场，但标准postcheck遇单个node对象崩溃。r11统一对象/数组/空的读取，纯fixture结论测试覆盖无残留通过、有残留失败；标准模板下一轮仍需实机复核。驱动删iso前只读核对事项数，postcheck复核统计结果。真实硬截止、重复hide、残影、>2000等比缩小及内存仍未测 |
| **11. 隐私拒绝与硬截止** | 复验6两次fresh正向核对通过（different0、occluded0），合成遮挡拒绝/helper卡住与170秒硬截止均未测。下一轮分别验证每次入口新检查、遮挡即停、卡住时杀完整树、180秒前窗口/进程0；不得用正常提前退出证明170秒兜底 |
| **12. 框选中其他唤起入口** | r8：托盘单击/双击、「显示主窗口」、「看没回应的提醒」、second-instance、Ctrl+Alt+N、无主窗时的 activate，在 `isSelecting()` 时不 show/focus 主窗，只 `refocusSelectors()`。r9：未答提醒的 `did-finish-load` 和主窗首次 `ready-to-show` 在执行那一刻再查一次；框选中只 refocus，不排队，会话结束后不自动补弹。r10：不在截图时，清未答标记的时机和范围与加守卫之前相同，点的那一下就清，加载完成后只定位。只有点下去时已经在截图，才不清标记、不显示主窗。点的时候没在截图、加载完成时已经在截图：标记已经清掉，只跳过定位并 refocus，不恢复标记。首次显示被挡下后，待恢复的最大化留到下次正常唤起。读取阶段和会话结束后恢复原行为。托盘「退出」照常退出。打包态没有应用菜单。实机未测 |
| **13. 提醒卡焦点与遮挡** | 自动弹卡用 `showInactive`，不主动拿焦点；它和框选窗在 Windows 上都是 topmost，谁盖住谁没有实测，待验。点系统通知会 `show` 并 `focus` 卡片。卡片「打开」和「我的一天」仍走未守卫的 `presentMainWindow`，会 show/focus 主窗。这三处保持原行为。不用层级名称推断遮挡 |
| **14. 截图中提醒弹卡和卡片动作的 Z 序和焦点** | 截图中提醒弹卡和卡片动作的 Z 序和焦点，作为已知限制观察，不阻断 |

复验4遗留`iso-1791168362423`的存在及补删自动审批拒绝已由报告记录；本轮没有打开、复制或删除它，不绕过旧拒绝记录。后续集中清理只针对核实在concentrated-real下且所属进程全部退出的测试目录。旧18张截图保留；当前各代码修复的实机状态仍待复验，不将单测或旧图写成新版实机通过。

## 10. 修改文件与标准自检

| 文件 | 修改原因 |
| --- | --- |
| `app/src/capture/CaptureApp.tsx` | 截图按钮/提示、状态、Esc取消、读回文字自动识别；r5主进程通知订阅与收尾共用focusSeq定位输入框末尾 |
| `app/src/capture/shot.ts` | 配置可用性、专用IPC请求生命周期与失败人话；r5取消/完成/失败恢复可编辑后通知统一焦点路径 |
| `app/src/capture/fail.ts`、`app/src/capture/ai.ts` | 共用随手记失败原因，避免两处兜底文案分叉 |
| `app/src/capture/capture.css` | 工具条截图状态及灰字提示样式 |
| `app/src/components/icons.tsx` | 首轮 shot 路径不符 v3；r1 改为 v3 圆角取景框和中心十字原路径，其他图标不变 |
| `app/src/lib/ipc-transport.ts` | 专用截图 bridge 类型；r5只加main→页面的焦点订阅，无新增RPC传输方法 |
| `app/capture-shot.html` | 本地框选页面与严格CSP |
| `app/src/capture-shot/selector.ts`、`selector.css` | 拖选/取消/视口映射与静止图暗层 |
| `app/test/capture-shot.test.tsx` | E-U1～U6行为验证；r5独立通知、取消/失败、读取中忽略及卸载迟到通知的真实DOM焦点/末尾断言 |
| `core/src/capture/fragment.ts` | 复用原文规范化，算法从ai文件抽出未改 |
| `core/src/capture/time-evidence.ts` | R1按字段证据白名单 |
| `core/src/capture/ai.ts` | 证据门槛、记录默认日期及非记录日期字段清理 |
| `core/src/capture/shot.ts` | vision读图提示/schema及结果验证 |
| `core/src/capture/shot-selection.ts` | 共用反向拖选矩形及视口到屏幕逻辑坐标的纯函数映射 |
| `core/test/capture-ai.test.ts` | 既有C测试按R1规格调整，具体断言变化见第1节 |
| `core/test/time-evidence-scan.test.ts` | E-T1～T4扫描白名单与歧义边界 |
| `core/test/capture-time-evidence.test.ts` | E-R1合并后的整体断言 |
| `core/test/capture-shot-contract.test.ts` | E-C1/E-C2真实接口层本地契约 |
| `main/src/capture-shot-geometry.ts` | 裁剪比例、边界和缩小纯函数 |
| `main/src/capture-shot-service.ts` | 内存会话、取消、OCR、引用释放；r7 `isSelecting()` 读会话 phase，finally 在 restore 之后无条件清会话 |
| `main/src/capture-shot-ipc.ts` | sender/主框架/登记窗口/URL及矩形校验 |
| `main/src/capture-shot-window.ts` | Electron隐藏/截取/框选/裁切的适配装配；r5原生show/置顶/focus且存活检查后向页面发送焦点通知；r7 `refocusSelectors` 只 focus 未销毁的框选窗 |
| `main/src/capture-shot-layout.ts` | r1 显示后全屏、双尺寸核对和单次纠正；私有尺寸握手的超时/中止/销毁清理 |
| `main/src/capture-shot-debug.ts` | r2 默认关闭的stdout阶段/心跳；专用集中驱动的开库前隔离路径核验 |
| `main/src/main.ts` | r2 只接入专用隔离核验，在单实例锁和开库前执行；正常启动未提供诊断ROOT不输出也不改变行为 |
| `main/src/capture-shot-preload.ts` | 独立窄桥，仅矩形与取消，私有图片显示 |
| `main/src/capture-window.ts`、`main/src/preload.ts` | 注册随手记所有者与专用开始/取消/读取通知；r5 preload增加焦点通知窄订阅及退订；r7 把截图会话视图交给 CaptureService.toggle |
| `main/test/capture-shot-geometry.test.ts` | E-G1～G6 |
| `main/src/capture-service.ts` | r7 toggle 入口读截图会话，框选中不开合小窗，只 refocus 框选窗 |
| `main/test/capture-shot.test.ts` | E-M1～M7 |
| `main/test/capture-shot-shortcut.test.ts` | r7 R6RB1：会话中/结束后/异常收尾/框选窗已毁时的 toggle，假窗口 |
| `main/test/capture-shot-abort.test.ts` | E-M8连接真正断开 |
| `main/test/capture-shot-ipc.test.ts` | E-I1～I3 |
| `main/test/capture-shot-security.test.ts` | E-S1～S2 |
| `main/test/capture-shot-window.test.ts` | r1 产品装配：顺序、双尺寸、纠正/拒绝、两屏一次取图、实际尺寸裁剪；r5取消/完成/失败收尾通知顺序，全用假Electron |
| `main/test/capture-shot-layout.test.ts` | r1 私有尺寸握手对应窗口/ID、超时、中止、窗口销毁的计时器清理 |
| `main/test/capture-shot-debug.test.ts`、`capture-shot-drive.test.ts` | r2 零输出/清理及隔离计划、阶段解析；驱动只导入纯函数，不执行产品或网格 |
| `main/test/capture-topmost.test.ts` | 补Electron装配mock所需handle/app.once/主框架属性，原断言不变 |
| `build/esbuild.mjs`、`vite.config.ts` | 打包独立preload与框选页面 |
| `build/capture.mjs` | 叫停前取证需要的CDP页面切换、框选鼠标事件与失败立即终止；续做未运行 |
| `build/capture-p2e.mjs` | 保留集中实机验证工具；r1 文件头明确会显示窗口和设计方安排时段，本轮未运行 |
| `build/capture-p2e-drive.mjs` | r3无调试器驱动，r4独立硬截止/fresh隐私，r5等待watchdog退出再删；r6按业务日检查、selector HWND满屏、非预期业务窗停止及角色/HWND输入保护；只写不跑 |
| `build/capture-p2e-helper.ps1`、`capture-p2e-seed.mjs` | r3 BOM/异步stdin助手；r5标题白名单角色，r6加入实际PID/根HWND、前台/落点元数据及输入前HWND复核；seed仅新隔离库markMorningShown/+08读回/跨日拒绝，r7再预置「测试原话 r7」暂存并读回，不输出标题正文 |
| `build/capture-p2e-control.mjs`、`capture-p2e-watchdog.mjs` | r4隐私/硬截止、r5清理；r6纯函数分离selector几何、其他产品窗与IME，并共用输入目标验证；导入无桌面副作用 |
| `main/test/capture-shot-drive-control.test.ts` | r4隐私及170秒协议；r5假进程测试disarm/exit/删除顺序、重试与错误、实际驱动接入/cwd及角色记录守卫 |
| `main/test/capture-window-lifecycle.test.ts` | r3 严格销毁替身，迟到高度/失焦与页面加载失败不冒出未捕获异常；r7 mock 补 isSelecting/refocusSelectors |
| `core/test/capture-shot-seed.test.ts` | r6实际临时隔离库预置/读回、+08业务午夜/月末/跨年及跨日拒绝；r7暂存纯函数与读回 |
| `main/test/capture-shot-drive-roles.test.ts` | r6混合窗口/确认HWND/四边±1、多屏纯数据、IME单列、前台/落点输入及驱动接入 |
| 本交付说明 | 汇总实现、红绿测试、门槛、图片路径、实验与集中待验证清单 |

按标准清单逐项自查，任务明确例外单列：

- [x] 范围：只在指定副本修改允许文件；状态及diff统计附后，逐文件原因见上表。
- [x] 未改schema、同步、remote、core/ai行为、线B权限撤回、rpc dispatch、D1禁碰文件或既有任务/设计/验收文档；只新增本说明与本任务授权的契约测试。
- [x] 未commit/push/reset/stash/clean/checkout，未装依赖，未用npx，未动node_modules联接。
- [x] 构建/测试/lint写日志，只读结尾与报错；30连跑只读汇总。未整份读取打包产物或大型导出。
- [x] 共用规范化、失败文案、坐标映射/裁剪纯函数；没有重复两套判断。
- [x] 按已明确的任务规格执行，低风险细节自行处理；“不等待确认”优先于通用清单的问询条目，没有额外审批流程。
- [x] 旧两主题逐张看过，03是同一张不分主题的框选页。固定小窗只拍一种宽度；r1/r2/r3新增外观没有补拍，按禁止启动Electron的硬规定列入第9节，未声称新版图片齐全。
- [x] 自动测试覆盖取消/禁用状态；样式复用焦点圈并有hover/active/disabled，截图按钮是标准button。真实Tab/焦点顺序复核列入集中验证，未冒充实机通过。
- [x] 配置/能力随设置刷新，文字追加立即重算规则并触发原有AI防抖；只有旧版主题证据齐全。多屏/缩放变化与新版主题实机项目见第9节。
- [x] 测试先红后绿，编号表与日志俱全；首次导入失败与断言失败如实区分。
- [x] 防抖用假时钟；业务日期固定2026-10-04；本地服务用safe-listen；HTTP断开按事件检查，不按真实等待时长。
- [x] 渲染测试先卸载/清理效果，再撤桩及恢复假时钟。
- [x] 首轮73新测试30轮通过；r1相关107条core和45条renderer/main再连跑30轮；r2相关107条core与62条renderer/main再连跑30轮，r2全量构建2轮通过，见第12节；r3相关测试30轮及构建2轮见第13节。
- [x] **断言未放宽按实际填写**：首轮C断言变化见第1节；r1按D4把C19业务日期从借安排日改为今天，按D1把E-G3的越界取消用例改为完全屏外取消，另增D1/I3边缘夹取断言；按D2改E-M7失败原因，按I1去掉E-S1构造全屏断言。r2由设计方明确把产品尺寸容差改为±1，新增差1/差2和累计边界断言，r1超差测试未放宽；末尾焦点测试先移走焦点以加强断言。未跳过失败测试，topmost原断言不变。
- [x] lint0错误64警告；不增加任务门槛风险。
- [x] 既有实机使用全新英文隔离根目录，启动前核实dbPath；不读正式/开发库，不改系统设置/注册表，不连接真实AI或同步。
- [x] 已有前后对照截图保留；此前实施方实验库清理有记录，不包含复验4遗留iso-1791168362423。该目录本轮未打开或删除；r5任务测试进程最终0，未来新版清理待第9节。
- [x] 透明圆角真实桌面对照已有两主题09证据；新增硬规定后不再执行桌面截图。未来集中复核由设计方安排，本会话不执行。
- [x] 仅曾运行隔离打包产物，无裸electron.exe、dev或安装包；后续pack/build只构建，没有启动应用或显示窗口。

### 首轮 git status --short（r1 最新输出见第11节）

```text
 M app/src/capture/CaptureApp.tsx
 M app/src/capture/ai.ts
 M app/src/capture/capture.css
 M app/src/components/icons.tsx
 M app/src/lib/ipc-transport.ts
 M build/capture.mjs
 M build/esbuild.mjs
 M core/src/capture/ai.ts
 M core/test/capture-ai.test.ts
 M main/src/capture-window.ts
 M main/src/preload.ts
 M main/test/capture-topmost.test.ts
 M vite.config.ts
?? app/capture-shot.html
?? app/src/capture-shot/selector.css
?? app/src/capture-shot/selector.ts
?? app/src/capture/fail.ts
?? app/src/capture/shot.ts
?? app/test/capture-shot.test.tsx
?? build/capture-p2e.mjs
?? core/src/capture/fragment.ts
?? core/src/capture/shot-selection.ts
?? core/src/capture/shot.ts
?? core/src/capture/time-evidence.ts
?? core/test/capture-shot-contract.test.ts
?? core/test/capture-time-evidence.test.ts
?? core/test/time-evidence-scan.test.ts
?? docs/history/p2/P2-线E-截图识别-交付说明.md
?? main/src/capture-shot-geometry.ts
?? main/src/capture-shot-ipc.ts
?? main/src/capture-shot-preload.ts
?? main/src/capture-shot-service.ts
?? main/src/capture-shot-window.ts
?? main/test/capture-shot-abort.test.ts
?? main/test/capture-shot-geometry.test.ts
?? main/test/capture-shot-ipc.test.ts
?? main/test/capture-shot-security.test.ts
?? main/test/capture-shot.test.ts
```

### 首轮 git diff --stat（Git不把未跟踪新文件计入此统计）

```text
 app/src/capture/CaptureApp.tsx    | 20 +++++++++++++++++++-
 app/src/capture/ai.ts             |  5 ++---
 app/src/capture/capture.css       |  6 ++++++
 app/src/components/icons.tsx      |  1 +
 app/src/lib/ipc-transport.ts      |  4 ++++
 build/capture.mjs                 | 23 +++++++++++++++++++++--
 build/esbuild.mjs                 |  1 +
 core/src/capture/ai.ts            | 12 +++++++-----
 core/test/capture-ai.test.ts      | 18 ++++++++++--------
 main/src/capture-window.ts        |  8 ++++++--
 main/src/preload.ts               |  6 ++++++
 main/test/capture-topmost.test.ts |  4 +++-
 vite.config.ts                    |  1 +
 13 files changed, 87 insertions(+), 22 deletions(-)
```

## 11. 返工 r1

依据设计方返工任务单和终验报告 I1～I3、D1～D6、m1～m7实施；没有改终验报告、parse.ts 或禁碰模块，没有启动 Electron、打包产物或任何取证脚本。此节的「实测」指 Node/Vitest、本地假服务和构建实测；窗口、屏幕、焦点的实机结论仍待第9节集中验证。

### 11.1 问题编号 → 修改 → 回归测试

| 编号 | 最终修改 | 实测测试名/文件 |
| --- | --- | --- |
| I1 | 构造不设 fullscreen；bounds→screen-saver→show→fullscreen。系统 getContentBounds 和页面 innerWidth/innerHeight 都符合 display.bounds 才可继续；最多一次取消全屏/纠正 bounds、contentBounds/恢复全屏，仍不符取消。页面回报超时也取消，零 AI 请求 | `main/test/capture-shot-window.test.ts`：`E-r1-I1 产品顺序`、`尺寸不符只纠正一次`、`bad 系统或页面尺寸仍不符`、`page 系统或页面尺寸仍不符`；全用假 Electron，锁的是产品适配器而非实验脚本 |
| I1 安全和清理 | 尺寸握手不增加页面 API；身份守卫和对应测量 ID 防止伪造/迟到回报。双 requestAnimationFrame 后自动回报，1秒超时；中止/销毁清理监听与计时器 | `capture-shot-ipc.test.ts`：`E-r1-I1 私有页面尺寸回报`；`capture-shot-security.test.ts`：`E-r1-I1 框选 preload 私有回报`；`capture-shot-layout.test.ts` 两条 `E-r1-I1 页面尺寸握手`（超时、错窗口/旧ID、中止、销毁） |
| I2 | 后置「周五截止」「10月8日截止」，前置「截止日期/截止时间」及冒号可证明截止依据；规则没有截止时采用合法 AI 截止并标黄 | `core/test/time-evidence-scan.test.ts`：4条 `E-r1-I2 截止语义`；`core/test/capture-time-evidence.test.ts`：`E-r1-I2 后置截止在合并层采用合法 AI 值并标黄` |
| I3 / m6 | getSources 只一次，按 display_id 选择图像；不要求 actual 与 round(bounds×scaleFactor) 完全相等。物理裁剪按 actual.width/bounds.width、actual.height/bounds.height 分别换算，floor/ceil 后夹到真实图像范围 | `capture-shot-geometry.test.ts`：`E-r1-I3 1707×960@1.5`、`1098×618@1.75`；`capture-shot-window.test.ts`：`E-r1-I3/m6 两块分数缩放屏只 getSources 一次`，实际图分别2560×1440、1920×1080，选副屏裁全图 |
| D1 | 预览、提交、物理裁剪共用 clampShotRect，拖出屏幕夹到边缘再确定；完全屏外、非法尺寸或夹后不足8×8取消 | `capture-shot-geometry.test.ts`：`E-r1-D1 跨出屏幕夹到边缘`（含反拖和夹后过小）；I3两条补物理越界夹取；原E-G1～G6仍通过 |
| D2 / m3 | 隐藏、截屏、框选失败返回本地 capture-failed，文案「没能截取屏幕，可以直接打字记下来。」；busy「上一次截图还没结束」。不会落入 AI 不可用文案，读取阶段的网关异常仍按网络失败 | `capture-shot.test.ts`：E-M7、`E-r1-D2 隐藏与选窗失败是本地失败`；`app/test/capture-shot.test.tsx`：`E-r1-D2 本地截屏失败与 busy 用专用文案`，并断言不包含AI |
| D3 | parse.ts保持不动；规则自身计数误判另开任务，不用证据扫描删除规则结果 | 原E-R1默认提醒测试和全量规则测试通过；禁碰文件diff为空。具体遗留见11.5，属于范围决定而非宣称修复 |
| D4 | AI判成记录时，保留规则已有业务日期；规则没有则默认记下这天，不借待办安排日，也不采用 AI 日期，即使原话有规则未识别的日期 | `capture-time-evidence.test.ts`：`E-r1-D4 AI 判成记录时业务日期默认今天`（明天/明晚/ISO）；`core/test/capture-ai.test.ts`：`C19 E-r1-D4 AI 识别为记录时`；既有E-R1记录默认今天仍通过 |
| D5 / m5 | 读取中输入框只读、提示行「Esc 取消」，识别按钮和类型切换禁用；Enter不进入识别，输入事件不能清掉读取状态。读回文字后可编辑，焦点及选区在原话末尾，仍自动进入规则/AI草稿流程 | `app/test/capture-shot.test.tsx`：`E-r1-D5 读取中只读并显示 Esc 取消`；E-U2/U3/U5仍验证填入/追加/取消/迟到丢弃 |
| D6 | 保留 build/capture-p2e.mjs，文件头明确用途、上屏风险及只在设计方集中时段运行；experiment.mjs不入仓库 | 静态核对文件头和Git文件清单；本轮未运行上述脚本，没有把说明核对算作实机通过 |
| m1 | 钟点要求语境并排除序数/计数；排除周计数、前往/台/门/期/面，ISO必须合法。报告probe-scan中的误判清单已转成测试 | `time-evidence-scan.test.ts`：22条 `E-r1-m1 计数及非法日期拒绝`、5条 `前不是截止`、1条 `真正钟点语境及合法闰日`。既有日历/提醒白名单和R1合并测试仍通过 |
| m2 | 在complete挂起期间验证会话还在但原图引用为0；隐藏/框选中hide不取消，读取中hide取消signal且不再restore | `capture-shot.test.ts`：加强E-M4，新增 `E-r1-m2 隐藏与框选中收起不取消`。两项变异实测均被抓住，见11.3 |
| m4 | shot图标改为v3:646圆角取景框加中心十字原SVG路径，替换旧直角框/方块 | `app/test/capture-shot.test.tsx`：`E-r1-m4 shot 图标使用 v3`，精确核对两条path；新版图片待集中补拍 |
| m7 | 更正03相同SHA、旧图标不符、读取释放原先无回归保护、§7.3仅实验窗口通过；旧图不能当新版证据 | 本说明第4、7、8、9、10节逐项更正；文档链接检查实测，外观与产品覆盖待实机 |

没有增加 RPC，`rpc.ts`、`rpc.test.ts` local-only清单、ai-guard快照均保持不变。新窗口布局文件只为专用截图IPC服务，不触碰rpc dispatch和通用信任集合。

### 11.2 先红后绿和断言变化

日志均在 `D:\CCSwitch\claude\agent-tmp\p2e\r1\`，工作目录为 `r1\cwd\`，npm使用指定副本的`--prefix`。测试先写后实现，留存以下真实结果：

| 红日志 | 实际失败与对应修正 |
| --- | --- |
| `core-red.log` | I2截止漏判、m1计数/非法日期误判、D4借安排日；实现前的真实断言失败 |
| `red-service-ui.log` | D2原本地错误被当网络/AI失败，D5原输入可编辑且提示行不符；4条失败 |
| `red-window-geometry.log` | I3原名义缩放越界和D1边缘整次取消；同轮window mock导入提升导致setup失败，未把setup失败当产品复现 |
| `red-window-behavior.log` | 修正mock之后产品装配5条真实失败：构造全屏、顺序、无纠正/拒绝、分数缩放；I1/I3实际红阶段 |
| `red-viewport-icon.log` | I1原构造全屏、没有私有尺寸回报/守卫，以及m4图标路径不符；4条真实失败 |
| `red-layout-handshake.log` | 新布局模块尚不存在的导入失败；不是产品行为复现，I1产品红证据另见上行 |

绿日志 `green-core.log` 为4文件107条通过，`green-renderer.log` 为8文件45条通过；最终版本以两轮build和30连跑证据为准。首次lint的3个startsWith/endsWith规则错误存于`lint-first-failed.log`，改为等价字符串判断后通过，没有屏蔽规则或降级配置。

返工新增**34条core + 17条renderer/main = 51条**。相关测试连续30轮每轮执行**107条core + 45条renderer/main = 152条**，覆盖全部返工新增、既有C识别及E图像接口契约/取消测试。`repeat-summary.json`的30个round全为core=0、renderer=0；每轮详情保存在`repeat-01-core.log`～`repeat-30-renderer.log`。

按批准规格调整旧断言而非放宽：C19业务日期10-06→10-04；E-G3只对完全屏外取消，并由D1/I3新增边缘夹取断言；E-M7截屏错误network→capture-failed且精确核对文案；E-S1要求constructor没有fullscreen属性，显示顺序由产品测试核对。E-S2先清空其他测试发送记录以保持独立；旧矩形/取消/图片安全断言不变。其余失败没有通过跳过、延长真实等待或修改阈值掩盖。

### 11.3 变异实测

| 变异 | 实测结果 | 日志 |
| --- | --- | --- |
| M3a 删除三处 screens.length=0 | exit1，E-M4在complete挂起期间以及E-r1-m2读取阶段都读到imageCount=1，期望0；2条失败，变异被抓住 | `mutation-M3a.log` |
| M9 删除hidden读取取消 | exit1，E-r1-m2的signal.aborted期望true但实际false；1条失败，变异被抓住，不靠等待超时 | `mutation-M9.log` |

变异只临时修改capture-shot-service.ts，逐轮恢复；`mutations.json`记录原始与恢复SHA256相同：`fe884a5b5bb815bc066be8d38febda93aeafe7dd5956de876af215149b543239`。最终源码没有变异残留，后续全量及30连跑均使用恢复版本。

### 11.4 最终门槛与证据范围

| 门槛 | r1最终实测结果 | r1日志 |
| --- | --- | --- |
| npm run typecheck | exit0，含模块边界与全部TypeScript；两轮build另各执行一次 | `typecheck.log`、`typecheck-exit.json` |
| npm test | exit0，core **1158/1158**、renderer/main **1251/1251**（76文件） | `test.log`、`test-exit.json`；两轮build内亦全量通过 |
| npm run lint | exit0，**0错误、63警告**，不超过65且未增加原63警告基线 | `lint.log`、`lint-exit.json` |
| npm run docs:check | exit0，本地Markdown无断链 | `docs-check.log`、`docs-check-exit.json` |
| git diff --check | exit0 | `diff-check.log`、`diff-check-exit.json` |
| 返工相关测试30轮 | **30/30**，每轮107条core和45条renderer/main全部通过 | `repeat-summary.json`、`repeat-*.log` |
| 全量build两轮 | **2/2 exit0**，均含typecheck、全量test、main/preload/renderer构建；只构建，未启动应用 | `build-1.log`、`build-1-exit.json`、`build-2.log`、`build-2-exit.json` |

**实测**：上述测试、变异、构建；本地HTTP连接取消；读取过程的引用计数；DOM只读、末尾焦点、文案、SVG精确路径。**静态核对**：权限/RPC/数据库/同步禁碰文件diff为空，图像没有产品落盘路径，私有桥仍仅两函数。**未实机**：新版框选窗实际满屏、任务栏、混合/分数缩放、多屏焦点、真实输入法、r1新外观截图。本轮没有使用隐藏窗口截图，因为本轮禁止启动Electron；已有18张首轮截图保留，新版缺的证据明确列第9节，不硬拍、不冒充新版证据。

最终机器核验记录为 `r1\final-audit.json`：七个检查/构建exit均为0，30轮通过，变异恢复哈希一致，禁碰路径diff为空，跟踪及未跟踪源码/说明无尾随空白；`r1\final-processes.json`确认本任务残留进程为0。分支仍为codex/p2-capture-shot，HEAD仍为83b6705，没有提交。

### 11.5 遗留与集中验证

- 规则parse.ts自己的「三点建议」「每周三次」「一点/第三点」等误判保留基线，本线不修；以后另开规则语料任务。扫描层已收紧，但不会删除规则已有结果。
- 第9节第1项必须在本机单屏100%使用**产品路径**验证I1，不用experiment。第2项覆盖分数缩放，第3项含display_id为空/负原点，第4～6项含非焦点屏Esc、原随手记快捷键层级、返回焦点和输入法；其余覆盖主题证据、任务栏、隐藏时序、取消/连接、大图与不落盘。
- record业务日期的D4范围只限制AI覆盖：规则已有业务日期仍保留；规则未给时默认今天。没有修改parse.ts的显式日期行为。
- 旧03两主题是同一张不分主题的框选页，不能证明满屏；旧实验成功只证明实验窗。新版修复目前由假窗口产品装配测试支持，等待设计方集中实机确认。

## 12. 返工 r2

依据终验报告末尾「复验1·代码」「复验1·实机」及返工单实施。日志目录 `D:\CCSwitch\claude\agent-tmp\p2e\r2\`，进程 cwd 为 `r2\cwd`，npm 使用本副本 `--prefix`。本轮没有启动打包产物、Electron、capture/experiment 或新集中驱动，没有截真实屏幕、模拟键鼠或显示任何窗口。下述实测均为 Node/Vitest、构建及本地假服务；独立方上次实机的结论单列，不能算作本轮验证。

### 12.1 问题编号 → 修改 → 回归测试

| 编号 | 修改及实际验证范围 | 对应测试名/文件 |
| --- | --- | --- |
| RI1 | 共用 `shotLayoutMatches` 比较内容区左/上/右/下各边及页面宽高，容许±1；不是简单对width/x分别放行而累计2。正有限尺寸检查保留，超差只纠正一次，仍不符取消 | `main/test/capture-shot-layout.test.ts`：`E-r2-RI1 175%`、`150% 系统与页面差1像素可用，比较各边`；`页面差2或左右边累计差2，纠正一次仍不符取消` |
| RB1 诊断 | 仅 `GCJL_SHOT_DEBUG=1` 启用，stdout打印 hiding/capture/window/measure/correct/ready/focus/focused/selection/reading/end/cancel；框选就绪后每500ms heartbeat，取消/结束清理。仅固定阶段和窗口ID，无原话、图像、请求体，不写文件 | `capture-shot-debug.test.ts`：`E-r2-RB1 没设GCJL_SHOT_DEBUG或非1时零输出、零心跳计时器`、`开启诊断只输出阶段和窗口ID，取消后心跳及计时器释放`；`capture-shot-window.test.ts`：`诊断就绪后每500ms心跳，真实IPC取消后停止并输出结束`，所谓真实IPC是实际产品handler配假Electron，不是实机 |
| RB1 等待清理 | 关闭选窗时先以null结束等待中的answer，再销毁窗口/测量/动态监听；避免留下选择等待和诊断计时器。动态尺寸失败以Error值结束answer，由已await的路径抛出，不在多屏尚准备时产生无人接收的rejection | 上述产品IPC取消测试仅证明结束后心跳不再增加、计时器0，不能据此说删除answer的兜底清理变异也能被抓住；复验2 RM6已更正这一证据限制。RB2纠正失败测试断言取消且零AI、无未处理rejection |
| RB1 驱动 | 新 `build/capture-p2e-drive.mjs` 不用调试器/CDP，操作者亲手按产品真实快捷键。新隔离APPDATA/LOCALAPPDATA/TEMP/TMP/userData；产品在开库前核对实际dbPath，异常即退出。编号网格及内存逐像素隐私核对、stdout阶段、心跳中断/总时长结束、本地固定AI回复 | `capture-shot-drive.test.ts`：`E-r2-RB1 集中驱动隔离计划全部落在新根目录，禁用调试/开发/同步启动参数`、`驱动只从stdout识别阶段；无调试连接、真实键盘由操作者发送`；`capture-shot-debug.test.ts`：`无诊断隔离模式不输出；显式实机模式在开库前检查所有路径` |
| RB2 | blur/resize 发现内容区变化后重设bounds/contentBounds、重新全屏，再核对页面及内容区±1；单窗口仅一次在途核对。已纠正且合格的取整尺寸记住一次，延迟自身resize不反复全屏；真正尺寸再变才重新核对。运行中仍不符取消，关闭/中止移除事件监听 | `capture-shot-window.test.ts`：两条 `E-r2-RB2 blur/resize 后1079高触发纠正，自身resize不形成嵌套循环`；`运行中纠正后仍超容差取消，零AI，不留下异步rejection`；`纠正后容许差1，延迟自身resize不反复全屏；真实尺寸再变才重新纠正` |
| RM1 | 实际缩略图比例和物理夹取实现原已正确，本轮加强不同名义/实际比例及浮点边界测试，无需重写裁剪。名义1.5、实际1.49；另测名义1但缩略图放大至2560宽，避免原测试只覆盖取整误差 | `capture-shot-geometry.test.ts`：`E-r2-RM1 实际1.49倍及被放大的小屏按实际图像比例裁切，不能借scaleFactor`；`浮点上溢一像素也按实际物理边界夹取`：1053×1053逻辑、1569×1569实际，未夹取会ceil到1570 |
| RM2 | 原产品已有读回末尾焦点逻辑；加强r1测试，先让截图按钮focus，再读取，读取中断言输入框没有焦点，读回断言焦点与末尾选区 | `app/test/capture-shot.test.tsx`：加强 `E-r1-D5 读取中只读并显示 Esc 取消`，N14现在导致焦点断言失败 |
| RM3 | 读取中「记到」两分段按钮disabled，不能间接修改类型；结束恢复可用，复用现有button禁用样式及键盘语义 | `app/test/capture-shot.test.tsx`：`E-r2-RM3 读取中记到分段禁用，归属与类型不被点击改变` |
| RM4 | 测量监听清理实现原已存在；对成功、1000ms超时、中止、窗口销毁、send抛错逐路径核对remove的是同一个abort监听，pending和timer都归零 | `capture-shot-layout.test.ts`：`E-r2-RM4 测量成功、超时、中止、销毁、send失败均移除同一 abort 监听` |

RI1与RB2区分：初次尺寸核对差1直接接受；失焦/resize时发现覆盖变化，即使仅少1，也主动尝试恢复精确覆盖，以满足1079高触发纠正的要求，纠正后的成功验收仍用同一个±1判断。没有把纠正失败吞成成功。r1的窗口顺序、超差取消、sender/私有测量ID、一次getSources、真实HTTP中止、读取引用释放和时间扫描测试继续通过。

未增加RPC；`rpc.ts`、`rpc.test.ts`、ai-guard快照未变。core没有r2修改。parse.ts仍保留基线误判，包括「三点建议」「每周三次」「明天前往」被当截止等，按D3另开规则识别任务。只读扫描不删除规则已有日期；记录业务日期D4保持不借AI。

### 12.2 RB1 静态排查

排查范围是产品截图调用链及可能同时到期的主进程调度；不是一次运行采样。**没有找到就绪后固定2秒触发的截图代码、同步轮询或死循环。不能仅据静态排查排除native窗口调用中的嵌套消息循环、系统对话框或OS焦点行为，也不能宣称RB1已修复或定责。**

| 代码/等待 | 时序与判断 |
| --- | --- |
| hide事件 await | 在截屏/建窗之前。hide事件一次resolve，service的interruptible监听会话中止；无同步循环。事件不返回可停在hiding，但不能解释已经ready后2秒停顿 |
| 合成等待150ms timer | 同样在截屏前，abort时clear timer并resolve；不是就绪后的定时器。原匿名abort监听随会话signal回收，并未伪称本轮全部监听算法都改过 |
| desktopCapturer.getSources await | 一次异步调用取得所有屏图，之前/之后检查signal。位于建窗前；无重复截屏循环，ready后不再调用 |
| loadFile/loadURL await | 每屏本地框选页加载，位于ready前。失败由select→service捕获为capture-failed；service有中止竞速，不同步堵主线程 |
| source.image.toDataURL、webContents.send | 原图PNG/dataURL编码是同步工作，随分辨率成本增长；但在页面测量及ready之前，不是ready后2秒的任务。只发给框选页，未发随手记页 |
| setBounds、setAlwaysOnTop、show、setFullScreen | Electron/native同步窗口调用，全部在测量前；没有JS等待循环。native内部是否嵌套消息循环无法静态证明，保留实机候选 |
| measure await、1000ms测量超时 | ready前每屏一轮，超差再一轮；回报成功即clear timer、remove abort、删除pending。超时/关闭/send失败reject均经await捕获。r2清理测试和N7保护锁住各路径；正常ready后没有这个旧超时继续跑。若之后发生blur/resize，才会开启新的同类测量 |
| preload双requestAnimationFrame | 在框选渲染进程，不是main timer；异步等待布局。慢页面可能触发main测量超时，但不构成JS同步阻塞或死循环 |
| ready后的nearestDisplay/focus | 取光标所在屏后一次focus，Electron/native同步调用，可能涉及前台/系统消息行为；静态不能排除。r2在focus前后分别输出focus/focused；heartbeat在focus之前注册，若只看到focus没有focused可缩小范围 |
| answer await | 被矩形/取消/关闭完成的Promise，无轮询、无定时唤醒，正常等待不阻塞事件循环。r2关闭选窗也完成answer；动态错误以Error值传递避免准备多屏期间早拒绝。会话interruptible中止有reject处理 |
| blur/resize纠正 await（r2） | 仅事件触发，不是ready后固定timer。running挡在途自身resize，已纠正且合格的取整尺寸挡延迟重复事件，尺寸变化才重新核对；失败有catch且回到已await的answer，退出移除窗口/abort监听，避免反复全屏纠正 |
| heartbeat500ms interval（r2） | 仅诊断1时新增，stdout固定短JSON，无图像转换、文件或网络；cancel/end/finally清理。普通运行零输出、零该计时器；驱动持续排空stdout/stderr。正常心跳可证明main JS仍在调度，停止则需区分native等待/JS停止/stdio问题 |
| crop、resize、toPNG、vision complete await | 仅用户选择之后执行；编码是同步但有尺寸边界，随后AI异步请求可真正中止。上轮无OCR请求且卡在框选，不能把这段误算为已发生的阻塞 |
| restore/show/pin/focus | 取消/结束或读取前才调用，不是无操作等待框选时的固定任务；同属native实机候选。恢复取决于session.restore，读取中收起取消不会重新恢复 |

其他可能同时到期的主进程任务也检查过，未修改其行为：

- `reminder-service.ts` 启动后3000ms bootTick、每30000ms tick，窗口关闭后0ms pump；`reminder-scheduler.ts` 每小时清理提醒账本。可能调用同步数据库查询或native通知/建窗，计时以应用启动/提醒事件为准，不以截图ready为准；本轮不能据静态排除巧合到期。
- `ui-state.ts` 偏好/窗口变更后400ms flush包含同步JSON写/rename；`main.ts` 主窗bounds持久化350ms。受变更触发，框选窗不接主窗持久化handler，没有就绪后自动2秒flush。虽无无限循环，同步磁盘延迟无法静态排除。
- `tray.ts` 系统主题/任务栏事件后300ms去抖，异步读取任务栏色，可能更新native托盘。没有截图专用轮询；相关Promise处理不在截图的answer里。
- `sync-scheduler.ts` 启动5秒、配置变化1秒及配置周期/退避；新隔离库未配同步，不会发服务请求；未连同步/WebDAV。自动备份启动5秒、每30分钟，调用异步runAutomatic，非截图定时器。
- `main.ts` 开发父进程探活2000ms在打包态直接返回，不会运行。once加载兜底10秒、自检的300/40/600ms等wait、照片测试2500ms均是自检/取证路径，新驱动清除SELFTEST/SHOT/TOUR/SYNCCHECK等环境，不会运行。本轮未执行这些路径。

**调试器猜测：无法确认，不能直接排除测试方式影响。** 逐项对照 `recheck1\real\drive.mjs`、`drive-run1.mjs`：两者用inspect-brk及remote-debugging启动，发送Debugger.enable，在初始断点执行隔离路径核对后Debugger.resume。没有setPauseOnExceptions、setBreakpoint或debugger语句，也没有Debugger.disable/removeBreakpoint；Debugger保持启用到进程结束。只发enable不等于显式开了「异常时暂停」。

run1在最初paused Promise用完后没有替换回调，若随后意外暂停不会恢复，确有测试方式风险。第2/3轮drive.mjs增加MAIN PAUSED日志并立即resume，但三轮drive.log没有MAIN PAUSED记录；不能把没有出现的异常断点当已证实根因。测量超时/取消确会抛出被捕获的异常，若外部实际开启异常暂停可停在调试器，但现有脚本与日志没有这一证据。CPU0、Win32仍响应、CDP求值不返回也兼容native嵌套等待；必须用第9节首项无调试器、真实前台/真实输入对照，再决定是否产品问题。

### 12.3 先红后绿、变异和重复测试

本轮新增**17条renderer/main测试**，core测试未增减，另加强已有末尾焦点测试。先写回归再实现：`red-ri1-rm3.log` 为差1不接受及「记到」未禁用的3条真实失败；`red-rb1-rb2.log` 为没有动态纠正/取消和诊断输出的4条真实失败，另含新debug模块尚不存在的导入失败，未把导入失败冒充产品复现。最终审查另发现容许差1与延迟resize组合可能重复纠正，补 `red-rb2-delayed-resize.log` 的真实断言失败后修正，`green-rb2-delayed-resize.log`为布局/产品窗口16条通过。驱动测试最初因Vite转换import.meta.url造成读文件setup错误，修为测试文件目录下的绝对路径后通过；不是产品问题。

RM1/RM2/RM4原实现已正确、原测试不足，因此不是声称改前产品一定失败；加强测试后自行临时制造报告指定回退，并确认是预期断言失败。每次恢复原始字节及SHA256，未通过延长真实等待、跳过测试或掩盖失败达到绿。

| 变异 | 实测预期红 | 证据 |
| --- | --- | --- |
| N7 删除测量removeEventListener | exit1，E-r2-RM4相同abort监听移除断言失败 | `mutation-N7.log` |
| N10 比例改回display.scaleFactor | exit1，E-r2-RM1实际1.49/混合屏放大裁剪断言失败 | `mutation-N10.log` |
| N11 删除物理right/bottom夹取 | exit1，E-r2-RM1浮点ceil宽高1570而非1569 | `mutation-N11.log` |
| N14 删读回setFocusSeq | exit1，加强E-r1-D5先移走焦点后的toHaveFocus失败 | `mutation-N14.log` |
| RI1-strict 容差变0 | exit1，175%及150%差1的两条断言失败 | `mutation-RI1-strict.log` |
| RI1-wide 容差变2 | exit1，页面/边累计差2应取消的断言失败 | `mutation-RI1-wide.log` |

`mutation-summary.json` 六项均killed=true、restored=true；延迟resize修正后重新执行六项变异及全部门槛。相关绿证据 `green-related-core.log`（4文件107条）、`green-related-renderer.log`（10文件62条）来自最终源码30连跑最后一轮；`green-drive.log`为驱动纯函数测试。连续30轮每轮**107条core + 62条renderer/main = 169条**全部通过，`repeat-summary.json`的30轮core/renderer均exit0，详情`repeat-01-core.log`至`repeat-30-renderer.log`。只运行纯测试，不运行驱动run()。

新集中驱动仅静态与纯函数检查：Node --check通过，PowerShell内嵌网格文本仅调用Parser.ParseInput，`drive-grid-parse.json`为0语法错误；没有执行Add-Type、创建Form、CopyFromScreen或任何输入。只说明语法与计划通过，不能证明网格/前台/退出行为在实机正确。文件头明确会显示桌面窗口、仅设计方安排时段运行，并须显式concentrated-real-validation参数。驱动由操作者真实输入产品快捷键，不自动注入按键；需重新打包才包含r2诊断。开库前核验ROOT模式在普通运行不生效、未设置诊断变量不输出。

### 12.4 最终门槛与证据边界

| 门槛 | r2实测结果 | r2证据 |
| --- | --- | --- |
| npm run typecheck | exit0，模块边界及全工程TypeScript | `typecheck.log`、`typecheck-exit.json`；两轮build再各执行一次 |
| npm test | exit0；core **1158/1158**，renderer/main **1268/1268**（78文件） | `test.log`、`test-exit.json`；两轮build各全量通过 |
| npm run lint | exit0；**0错误、63警告**，不超过65、不增加原63基线 | `lint.log`、`lint-exit.json` |
| npm run docs:check | exit0，本说明和本地Markdown链接检查 | `docs-check.log`、`docs-check-exit.json` |
| git diff --check | exit0，另外核对未跟踪新源码/说明空白 | `diff-check.log`、`diff-check-exit.json` |
| 相关测试连续30轮 | **30/30**，每轮107core与62renderer/main通过 | `repeat-summary.json`、`repeat-*.log` |
| npm run build两轮 | **2/2 exit0**，typecheck/test/main/preload/renderer构建均通过；没有启动任何构建产物 | `build-1.log`、`build-2.log`及exit JSON |

**实测**：上述假窗口装配、纯函数、DOM禁用/失焦后归还、HTTP取消、变异、假时钟及构建。**静态核对**：阶段日志无正文/图片、默认关闭，截图无产品写盘路径，禁碰文件diff为空，无新RPC；检查驱动调试器代码，未运行驱动。**独立方上次实机已确认**：100%单屏满屏、任务栏覆盖、一次无残影。**待集中实机**：RB1先定责、RB2产品失焦、缩放/多屏/前台/IME和第9节其余未测项；本轮不能给出RB1根因或宣称所有实机问题已解决。

标准清单按第10节重新逐项自查；新文件与main.ts接入原因已补表。仅按设计方RI1放宽产品容差并增加双向边界断言，未放宽已有超差/焦点断言，没改core/ai、parse.ts、schema、同步、B权限撤回或D1文件。当前分支/HEAD不变，没有提交或安装依赖。最新范围、空白、进程核验见 `r2\final-audit.json`、`final-processes.json`；本轮新增尾随空白0，main.ts自检模板的旧尾空白在HEAD已有，保留原样。没有启动实机路径，也没有新合成产品库需要删除。

### 12.5 r2最新工作区清单

以下git状态包含首轮和r1保留的全部E改动；终验报告是既有未跟踪输入文件，只读取，没有修改。Git diff --stat不计入未跟踪新文件；逐个修改原因见第10节，新旧范围均为同一副本。

标准自检逐项补核：修改路径和理由见第10节新增两文件；断言调整见11.2；51条返工测试全部纳入30轮；build两轮、lint基线与最终门槛均通过。没有启动窗口、Electron、取证脚本，没有读取正式/开发库、真实AI/key、同步/WebDAV；没有安装依赖、npx或Git写操作。实机与新版截图项按硬规定列待验，未打成“实机通过”。最新状态及统计附下，终验报告为已有未跟踪文件，本轮只读未改。

### r1 git status --short（含新文件）

```text
 M app/src/capture/CaptureApp.tsx
 M app/src/capture/ai.ts
 M app/src/capture/capture.css
 M app/src/components/icons.tsx
 M app/src/lib/ipc-transport.ts
 M build/capture.mjs
 M build/esbuild.mjs
 M core/src/capture/ai.ts
 M core/test/capture-ai.test.ts
 M main/src/capture-window.ts
 M main/src/preload.ts
 M main/test/capture-topmost.test.ts
 M vite.config.ts
?? app/capture-shot.html
?? app/src/capture-shot/
?? app/src/capture/fail.ts
?? app/src/capture/shot.ts
?? app/test/capture-shot.test.tsx
?? build/capture-p2e.mjs
?? core/src/capture/fragment.ts
?? core/src/capture/shot-selection.ts
?? core/src/capture/shot.ts
?? core/src/capture/time-evidence.ts
?? core/test/capture-shot-contract.test.ts
?? core/test/capture-time-evidence.test.ts
?? core/test/time-evidence-scan.test.ts
?? docs/history/p2/P2-线E-截图识别-交付说明.md
?? docs/history/p2/P2-线E-截图识别-终验报告.md
?? main/src/capture-shot-geometry.ts
?? main/src/capture-shot-ipc.ts
?? main/src/capture-shot-layout.ts
?? main/src/capture-shot-preload.ts
?? main/src/capture-shot-service.ts
?? main/src/capture-shot-window.ts
?? main/test/capture-shot-abort.test.ts
?? main/test/capture-shot-geometry.test.ts
?? main/test/capture-shot-ipc.test.ts
?? main/test/capture-shot-layout.test.ts
?? main/test/capture-shot-security.test.ts
?? main/test/capture-shot-window.test.ts
?? main/test/capture-shot.test.ts
```

### r1 git diff --stat（不含未跟踪文件）

```text
 app/src/capture/CaptureApp.tsx    | 34 +++++++++++++++++++++++++++++-----
 app/src/capture/ai.ts             |  5 ++---
 app/src/capture/capture.css       |  6 ++++++
 app/src/components/icons.tsx      |  1 +
 app/src/lib/ipc-transport.ts      |  4 ++++
 build/capture.mjs                 | 23 +++++++++++++++++++++--
 build/esbuild.mjs                 |  1 +
 core/src/capture/ai.ts            | 18 ++++++++----------
 core/test/capture-ai.test.ts      | 22 ++++++++++++----------
 main/src/capture-window.ts        |  8 ++++++--
 main/src/preload.ts               |  6 ++++++
 main/test/capture-topmost.test.ts |  4 +++-
 vite.config.ts                    |  1 +
 13 files changed, 100 insertions(+), 33 deletions(-)
```


```text
 M app/src/capture/CaptureApp.tsx
 M app/src/capture/ai.ts
 M app/src/capture/capture.css
 M app/src/components/icons.tsx
 M app/src/lib/ipc-transport.ts
 M build/capture.mjs
 M build/esbuild.mjs
 M core/src/capture/ai.ts
 M core/test/capture-ai.test.ts
 M main/src/capture-window.ts
 M main/src/main.ts
 M main/src/preload.ts
 M main/test/capture-topmost.test.ts
 M vite.config.ts
?? app/capture-shot.html
?? app/src/capture-shot/
?? app/src/capture/fail.ts
?? app/src/capture/shot.ts
?? app/test/capture-shot.test.tsx
?? build/capture-p2e-drive.mjs
?? build/capture-p2e.mjs
?? core/src/capture/fragment.ts
?? core/src/capture/shot-selection.ts
?? core/src/capture/shot.ts
?? core/src/capture/time-evidence.ts
?? core/test/capture-shot-contract.test.ts
?? core/test/capture-time-evidence.test.ts
?? core/test/time-evidence-scan.test.ts
?? docs/history/p2/P2-线E-截图识别-交付说明.md
?? docs/history/p2/P2-线E-截图识别-终验报告.md
?? main/src/capture-shot-debug.ts
?? main/src/capture-shot-geometry.ts
?? main/src/capture-shot-ipc.ts
?? main/src/capture-shot-layout.ts
?? main/src/capture-shot-preload.ts
?? main/src/capture-shot-service.ts
?? main/src/capture-shot-window.ts
?? main/test/capture-shot-abort.test.ts
?? main/test/capture-shot-debug.test.ts
?? main/test/capture-shot-drive.test.ts
?? main/test/capture-shot-geometry.test.ts
?? main/test/capture-shot-ipc.test.ts
?? main/test/capture-shot-layout.test.ts
?? main/test/capture-shot-security.test.ts
?? main/test/capture-shot-window.test.ts
?? main/test/capture-shot.test.ts
```

```text
 app/src/capture/CaptureApp.tsx    | 36 ++++++++++++++++++++++++++++++------
 app/src/capture/ai.ts             |  5 ++---
 app/src/capture/capture.css       |  6 ++++++
 app/src/components/icons.tsx      |  1 +
 app/src/lib/ipc-transport.ts      |  4 ++++
 build/capture.mjs                 | 23 +++++++++++++++++++++--
 build/esbuild.mjs                 |  1 +
 core/src/capture/ai.ts            | 18 ++++++++----------
 core/test/capture-ai.test.ts      | 22 ++++++++++++----------
 main/src/capture-window.ts        |  8 ++++++--
 main/src/main.ts                  |  3 ++-
 main/src/preload.ts               |  6 ++++++
 main/test/capture-topmost.test.ts |  4 +++-
 vite.config.ts                    |  1 +
 14 files changed, 103 insertions(+), 35 deletions(-)
```

## 13. 返工 r3

本轮按复验2 RB3返工，工作分支和HEAD仍是`codex/p2-capture-shot` / `83b6705`。没有启动产品、Electron、取证脚本或原生助手，没有上屏、真实截屏、模拟键鼠，也未读正式/开发库。证据目录：`D:\CCSwitch\claude\agent-tmp\p2e\r3\`。

### 13.1 RB1定责与RB3根因

**独立方实测**（报告RR.1～RR.3，`recheck2/real/evidence-1791157429826/results.json`）：无调试器，真实快捷键拿到前台，框选6秒有11次心跳，真实Esc出现cancel/end；RB1判为旧测试方式引起，限单次、单屏100%。r2第12.2节是当时静态结论，本节更新结论；RB3发生在关窗之后，与框选中旧RB1无关。

**本轮单测实测与静态定位**：Electron销毁之后`BrowserWindow.webContents` getter会抛错，旧closed回调和closeSelectors循环在检查销毁状态之前读取了它。原替身销毁后仍给出webContents，导致此前绿测试漏报。本轮替身的webContents/getBounds/getContentBounds/显示/布局方法在销毁后抛`Object has been destroyed`，并计非法读取。17条装配测试最初全部失败，含5个未处理rejection，与报告根因一致。

修复在建窗后立即保存contents及数值windowId，selector列表保留`{win,windowId}`，closed/gone和收尾均用缓存ID；停止监听、移除map与关闭尺寸测量共用disposeSelector。销毁前先isDestroyed，迟到测量/焦点/读取通知/高度回报在使用原生对象前检查存活。没有注册全局uncaughtException吞错误。截图回调局部通过guardShotCallback兜底，异常记录固定callback-error阶段（仅诊断打开时stdout，无异常正文/图像/原话），失败路径停止或取消当前流程；关闭stdout也不能让诊断冒成窗口回调异常。

### 13.2 全线生命周期排查表（静态逐处核对）

| 文件/入口 | 原风险与本轮处理 | 现在的访问边界 |
| --- | --- | --- |
| capture-shot-window：建窗/登记所有者 | 建窗马上缓存contents/windowId；登记时存ownerId | 仅存活窗口同步读取一次，迟到回调用数值ID |
| capture-shot-window：closed / render-process-gone（原:67/:68） | 原来销毁后取w.webContents.id，已修 | disposeSelector只处理ID/map/Promise，没有原生getter；重复关闭幂等 |
| capture-shot-window：closeSelectors（原:26） | 原先先取webContents再判毁，r3已修；r3仍漏传关窗失败，r4补修 | 按缓存ID清理并检查isDestroyed；继续尝试其他屏但聚合失败；未确认全部销毁前保留登记，向service抛出失败，finally再尝试 |
| capture-shot-window：hide / 150ms超时 / abort | await hide后可能窗口已毁，已修；合成等待abort监听改为正常完成也移除 | await前后检查isDestroyed；hide监听仅resolve；timer/abort只清计时器、监听和resolve，不读窗口 |
| capture-shot-window：loadURL/loadFile后的继续 | await期间可取消并毁窗，已修 | 先signal.throwIfAborted及isDestroyed，再用缓存contents发冻结画面；迟到load不会读毁窗 |
| capture-shot-window：focus、restore | OS可关闭当前选窗/所有者；已加强 | focus前检查存活；restore在show/置顶后再检查，回调异常局部终止且日志不含正文 |
| capture-shot-window：onReading | 原owners.get()?.webContents未判毁，已修 | owner存活才send；异常取消且不再恢复失效owner |
| capture-shot-window：viewport、before-quit、owner closed | 增加局部回调兜底 | 尺寸处理受IPC信任守卫；退出仅缓存ID取消；owner closed只删map，没有getter |
| capture-shot-layout：prepare await测量后 | 原await后直接getContentBounds，已修 | 初始化前、每次测量前后判isDestroyed，缓存contents与ID；Error由服务层await处理 |
| capture-shot-layout：blur/resize及其异步catch/finally | 原迟到事件读窗口/再次取webContents，已修 | stopped/running/aborted/destroyed守卫；await后重查存活；catch局部记录/结束answer；finally只改running |
| capture-shot-layout：stop及1000ms超时/abort/close | clean原来引用contents.id，改为数值ID | stop只removeListener与AbortSignal（EventEmitter JS操作）；超时/abort/close只清map/监听/计时器及拒绝Promise，不读原生窗口 |
| capture-shot-ipc：owner hide/closed/gone/navigation | callback缓存id，并加入局部兜底 | hide先判win.isDestroyed；其余回调只删除map/取消会话，不读webContents |
| capture-shot-ipc：selector closed/gone/navigation | 已缓存id，补回调兜底 | closed先删登记再choose(null)；gone/导航用缓存ownerID，重复回调安全 |
| capture-shot-ipc：start/cancel/selected/viewport的信任判定 | 原判定读win.webContents，改用已登记contents | sender/窗口/contents存活才读主框架，身份/URL同样严格；销毁后的迟到IPC拒绝；异常局部记录，start拒绝不伪装成功 |
| capture-shot-service：cancel/hidden/interruptible/finally | 无窗口getter不等于收尾成功；r3适配器吞错曾导致继续OCR，r4修正结果契约 | 选择后必须成功关闭全部框选窗才进入reading；finally清理异常转capture-failed，不冒出未处理异常；删除会话避免busy，保留适配器未关窗登记。原引用释放/HTTP断开测试保留 |
| capture-shot-debug：500ms心跳/结束 | 不含窗口对象 | 只有数值ID、计时器与stdout；默认零输出，end/cancel清心跳；writer异常不会冒出 |
| capture-shot-geometry / capture-shot-preload | geometry纯函数；preload是框选渲染进程窄桥 | 没有BrowserWindow或主进程webContents回调；preload只处理DOM/IPC，不扩权限 |
| capture-window：blur/closed/height/导航/load catch | 迟到height原取win.webContents，页面加载Promise原没有catch；已修 | 建窗缓存contents/ID；迟到blur/height/导航先判存活；closed只处理服务与IPC监听；load拒绝已接住，销毁后不读原生属性 |
| capture-window：startCapture/registerShot | 只装配shot adapter，没有延迟原生访问 | 服务拥有owner登记，关闭数值ID清理与截图取消同一路径 |
| main.ts：本线的checkShotDebugIsolation接入 | 本线仅新增import及单实例锁前的隔离检查 | 开库、建窗之前读app路径/环境，没有BrowserWindow，也没有closed/gone/blur/resize/hide/超时/finally改动；其余main基线回调未改 |
| preload.ts：本线start/cancel/onShotReading | 随手记渲染preload，不是主进程窗口回调 | 仅专用IPC，取消用字符串requestId；无图像下发随手记、无主进程BrowserWindow访问 |

闭窗、取消、完成、重复关闭、gone后关闭都断言没有未捕获异常、非法读取0、计时器0、动态监听0。还补加载挂起取消/迟到resolve、blur测量挂起销毁、owner关闭后迟到导航/IPC/高度、页面加载拒绝和回调异常兜底。EventEmitter上的removeListener在Native窗口销毁后仍是JS操作；未在清理时调用getBounds/webContents等原生getter。

### 13.3 不明235×44窗口与驱动

以下为r3当时静态结论；独立复验4已确认235×44为搜狗SoPY_Status，后续524×181产品窗口的推断与限制见15.2。

**静态能确认的结论**：它在首次唤起S2已经出现（矩形1690,607,235,44），早于框选关闭及RB3。RB3之后新增的是572×313错误框，二者不是同一个窗口。全仓只有主窗、688宽随手记、提醒卡片（due/missed/morning加出血后的总宽484/564/524）及display.bounds大小框选四处BrowserWindow工厂；E新增的唯一窗口是全屏框选，无235×44工厂，没有新增提示条/托盘菜单。因此排除本线直接创建的BrowserWindow，也不能用RB3错误框解释它。

**无法静态确定的部分**：旧助手只记录PID及矩形，没有HWND类名、owner或窗口内容；原生Chromium工具提示/IME辅助窗不能单凭尺寸区分，不能如实写成“已查明具体身份”。本轮不允许上屏，故没有擅改其他功能或把猜测当修复。新助手在产品PID范围增加GetClassName/owner/矩形元数据；未查明时仍保留多窗口拒绝取证。下次第9节第2项据此定身份和截图时该不该出现。

仓库驱动合并复验方`recheck2/real/drive-b.mjs`、`helper.ps1`和隔离预置逻辑：修正原仓库ReadLineAsync/编码/CLIXML/回复id/绝对证据路径及人工配置局限。helper保留UTF-8 BOM、UTF-8流、一元逗号坐标数组和带id的grid/minimize回复；自动真实输入通过SendInput且只给前台产品/产品坐标。预置只创建新隔离空库、本地回环假服务、专用快捷键；旧测试路径改为可随仓库搬迁的相对模块路径。入口必须显式集中验证flag，导入纯函数不运行；遇callback-error立即记RB3并清场，优先验证取消无错误框，再验证完成。

**本轮静态/单测检查**：Node --check两模块通过，PowerShell Parser检查0错误且executed=false；集中驱动隔离计划、导入入口、禁调试连接、BOM、异步stdin、回复id、窗口类名元数据均有断言。**未实机运行**，未编译或执行助手C#，没有声称新整合驱动已跑通。复验方实际跑通的是其原drive-b/helper组合。

### 13.4 问题编号 → 测试和红绿日志

| 编号 | 回归测试 | 证据 |
| --- | --- | --- |
| RB3关键生命周期 | capture-shot-window：E-r3-RB3 close/cancel/complete/repeat-close/gone-close严格替身五例 | rb3-red.log：17失败/5未处理错误；rb3-green.log：相关7文件39测试全过 |
| RB3迟到事件/await | 同文件owner已关闭后迟到通知与IPC、异步加载取消、blur测量挂起销毁 | 绿测试非法读取0、监听/计时器0；纳入相关30轮 |
| RB3随手记装配 | capture-window-lifecycle：关闭后迟到高度/失焦与重复关闭、加载失败只进诊断 | capture-owner-red.log：1失败/1未处理rejection；最终两例全过 |
| RB3局部异常边界 | capture-shot-window：回调抛错局部终止；capture-shot-debug：默认零输出、开启固定阶段、收尾抛错和stdout关闭 | stdout仅固定callback-error和ID，无异常正文；原正常阶段/心跳/默认关闭测试仍通过 |
| RB3变异 | 恢复原closed中读取w.webContents.id | mutation-RB3.log：exit1，9失败/10通过；恢复逐字节及SHA256一致，mutation-summary.json记录killed/restored=true |
| 驱动整合 | capture-shot-drive：隔离计划及E-r3-drive可用驱动结构、安全与BOM | drive-assertion-red.log保留旧“人工配置”静态断言因新自动驱动变化失败，不冒充产品缺陷；grid回复名断言曾误写，改为复验原grid-ready，不放宽id要求 |

本轮新增12条renderer/main测试（原1268→1280、78→79文件），core保持1158。不声称每个后续加强用例都单独经历红；实际最初RB3严格替身红及随手记迟到回调红已经留存，修好后再加强异步和兜底用例。没有跳过测试或用加长真实时间解决；流程均用假时钟。旧布局/IPC测试只补isDestroyed替身接口，信任、超差、取消、焦点断言未放宽；驱动断言按本轮合并自动真实输入的要求改写并加安全检查。

### 13.5 门槛与自检（最终结果核对见final-audit.json）

| 门槛 | 本轮结果/日志 |
| --- | --- |
| npm run typecheck | exit0，typecheck.log，架构边界和全部TS通过 |
| npm test | exit0，core1158/1158、renderer/main1280/1280，79文件，test.log |
| npm run lint | exit0，0错误63警告，与r2相同；lint.log。整合驱动增加的5警告已修，不用抑制规则 |
| npm run docs:check | exit0，216篇Markdown、断链0；docs-check.log及exit元数据 |
| git diff --check | exit0，diff-check.log及exit元数据；新增尾随空白0，旧main.ts空白保留 |
| 相关新测试30轮 | core107＋renderer/main74，每轮各exit0；repeat-summary.json及逐轮日志 |
| 全量build两轮 | 两轮exit0；build-1.log、build-2.log及exit元数据；仅构建，不pack、不运行产品 |
| RB3变异与恢复 | exit1捕获旧写法，原文件字节/SHA256恢复一致 |
| 驱动静态检查 | Node语法检查通过；drive-grid-parse.json为0错误、未执行助手 |

标准清单逐条按第10节执行；r3新增文件用途已补表。本轮保护路径diff空：parse.ts、core/schema、core/src/ai、remote/sync、线B、rpc dispatch及local-only/ai-guard快照、D1文件均未改。进程cwd为r3/cwd，npm --prefix指向唯一副本；日志只看结尾/报错，30轮只看汇总；无依赖安装或Git写操作，node_modules联接未动。没有上屏故不新增取证图片或合成产品库，既有截图保留。终验报告只读；本轮不写持久记忆。

### 13.6 证据边界与遗留

实测是单测/本地HTTP/变异/门槛；静态是生命周期排查和驱动结构，独立方复验2单屏结论单列。r3当时不能宣布RB3实机复核通过、235×44具体身份已确定、多屏/缩放/IME已测或整合驱动已实跑；235×44的复验4结论现已更新在15.2。当前未能完成的实机核对全部放第9节，由设计方安排。

复验2代码的RM5（持续外部尺寸漂移的纠正次数上限）、RM7（初始化±1尺寸第一次blur的冗余纠正）没有设计方新规则，本轮不擅自改变纠正规格，仍需独立集中观察/设计决定；RM6兜底清理删减变异可能由其他清理路径接住，不再宣称每个冗余清理变异必红。规则parse.ts的“三点建议/每周三次”误判与规则识别增强仍留后续独立任务，按禁令本轮不改。

### 13.7 最新工作区清单

`git status --short`（含首轮/r1/r2保留改动，终验报告为既有未跟踪只读文件）：

```text
M app/src/capture/CaptureApp.tsx
 M app/src/capture/ai.ts
 M app/src/capture/capture.css
 M app/src/components/icons.tsx
 M app/src/lib/ipc-transport.ts
 M build/capture.mjs
 M build/esbuild.mjs
 M core/src/capture/ai.ts
 M core/test/capture-ai.test.ts
 M main/src/capture-window.ts
 M main/src/main.ts
 M main/src/preload.ts
 M main/test/capture-topmost.test.ts
 M vite.config.ts
?? app/capture-shot.html
?? app/src/capture-shot/
?? app/src/capture/fail.ts
?? app/src/capture/shot.ts
?? app/test/capture-shot.test.tsx
?? build/capture-p2e-drive.mjs
?? build/capture-p2e-helper.ps1
?? build/capture-p2e-seed.mjs
?? build/capture-p2e.mjs
?? core/src/capture/fragment.ts
?? core/src/capture/shot-selection.ts
?? core/src/capture/shot.ts
?? core/src/capture/time-evidence.ts
?? core/test/capture-shot-contract.test.ts
?? core/test/capture-time-evidence.test.ts
?? core/test/time-evidence-scan.test.ts
?? docs/history/p2/P2-线E-截图识别-交付说明.md
?? docs/history/p2/P2-线E-截图识别-终验报告.md
?? main/src/capture-shot-debug.ts
?? main/src/capture-shot-geometry.ts
?? main/src/capture-shot-ipc.ts
?? main/src/capture-shot-layout.ts
?? main/src/capture-shot-preload.ts
?? main/src/capture-shot-service.ts
?? main/src/capture-shot-window.ts
?? main/test/capture-shot-abort.test.ts
?? main/test/capture-shot-debug.test.ts
?? main/test/capture-shot-drive.test.ts
?? main/test/capture-shot-geometry.test.ts
?? main/test/capture-shot-ipc.test.ts
?? main/test/capture-shot-layout.test.ts
?? main/test/capture-shot-security.test.ts
?? main/test/capture-shot-window.test.ts
?? main/test/capture-shot.test.ts
?? main/test/capture-window-lifecycle.test.ts
```

`git diff --stat`（不含未跟踪新文件；逐文件原因见第10节）：

```text
app/src/capture/CaptureApp.tsx    | 36 ++++++++++++++++++++++++++++++------
 app/src/capture/ai.ts             |  5 ++---
 app/src/capture/capture.css       |  6 ++++++
 app/src/components/icons.tsx      |  1 +
 app/src/lib/ipc-transport.ts      |  4 ++++
 build/capture.mjs                 | 23 +++++++++++++++++++++--
 build/esbuild.mjs                 |  1 +
 core/src/capture/ai.ts            | 18 ++++++++----------
 core/test/capture-ai.test.ts      | 22 ++++++++++++----------
 main/src/capture-window.ts        | 35 ++++++++++++++++++++++-------------
 main/src/main.ts                  |  3 ++-
 main/src/preload.ts               |  6 ++++++
 main/test/capture-topmost.test.ts |  4 +++-
 vite.config.ts                    |  1 +
 14 files changed, 119 insertions(+), 46 deletions(-)
```

## 14. 返工 r4

依据终验报告第740行起“复验3·代码”的R3I1～R3I3，以及副本外`recheck3/probes/lifecycle.test.ts`的P3。全部改动在原副本/原分支，未提交；证据根目录为`D:\CCSwitch\claude\agent-tmp\p2e\r4\`。本轮不启动产品、Electron、驱动或网格助手，不截图、不模拟输入；实测仅指Node/Vitest/构建及假进程测试。

### 14.1 问题编号 → 实现 → 测试

| 编号 | 修改 | 对应回归测试 |
| --- | --- | --- |
| **R3I1 / P3（产品）** | closeSelectors按缓存ID清理，聚合destroy/dispose失败；每个窗口都尝试关闭，只有确认全部isDestroyed才删除selectors登记。失败向service抛出固定错误，停止进入OCR；finally再次清理，收尾异常覆盖原成功结果为capture-failed。会话删除避免busy，未关窗登记继续由适配器持有，下一次hide先清旧窗，不能覆盖旧列表 | capture-shot-window：`E-r4-R3I1 P3 destroy失败必须capture-failed、零OCR；finally找到原窗再清理，debug=false/true`；`持续关窗失败保持登记；后续请求先清旧窗，不覆盖或永久busy`。capture-shot.test：`finally关窗失败覆盖OCR成功结果，释放会话、不产生未处理异常` |
| **R3I1 / 恢复异常** | guard继续阻止异常冒成全局未捕获，但不再吞掉恢复错误；restore显式向service传失败，finally将其变为capture-failed。reading阶段只在框选窗关闭及小窗恢复成功后进入 | capture-shot-window：`E-r4-R3I1 finally恢复窗口异常也必须返回失败，不能被guard当成功`；原r3回调异常用例加强为capture-failed |
| **R3I2 / 每次核对** | enterSelection统一调用checkGridBeforeSelection，无核对缓存；第5项、RB2再进入、读回/读取/边缘等路径均重新请求helper检查。different必须0、各屏底部位置属于网格、checked占total至少50%；计数非法、覆盖不足、外来遮挡或helper异常立即stop整轮，取消在途等待，不降门槛继续 | capture-shot-drive-control：`E-r4-R3I2 每次框选fresh核对；第5项/RB2也走同一入口，任一隐私条件失败停止整轮`；`请求核对失败或helper异常同样整轮停止，不沿用上次结果` |
| **R3I2 / 产品区域与图像** | 删除SnapRect、snap指令、全部屏幕矩形PNG写入及调用；删掉24px扩边排除和核对时抬高窗口的RaiseApp逻辑。helper真屏Bitmap仅局部比对并Dispose；产品矩形内另按16px网格/边缘/中心WindowFromPoint归属抽样，外来进程遮挡计occluded；透明边角若属于网格还必须是网格原像素，中心必须属于产品。比较区域及归属计数一起返回，不把整块矩形无条件当安全区 | capture-shot-drive-control：`E-r4-R3I2 源码守卫：无屏幕PNG路径，产品区域独立WindowFromPoint核对，不能抬高窗口绕过遮挡`；静态源码检查和控制层计数拒绝测试。**未执行/编译C#，真实WindowFromPoint行为仍待验** |
| **R3I3 / 独立硬截止** | 在任何产品/助手启动前先另起Node看门狗并等ready；看门狗自身计时170000ms，不依赖主驱动/UIA事件循环，直接taskkill /T /F杀助手（网格同进程）、产品及父驱动树，子树先、父树后。父管道断开立即杀树，晚登记也直接杀；正常清场确认产品0且助手退出后才disarm。移除旧180秒停止请求 | capture-shot-drive-control：`E-r4-R3I3 helper卡住不响应：170秒独立截止杀全部进程树，并立即拒绝在途请求`；`独立看门狗协议：helper无响应也在170秒杀子树再杀父树；通知失败不妨碍清场`；`主驱动管道断开立即杀树；正常disarm去掉独立计时器` |
| **R3I3 / 立即拒绝和超时** | stop先永久取消helper请求表，再杀树；全部请求定时器立即清除、在途Promise拒绝，新请求拒绝。启动await后检查本轮是否已结束，避免停止后继续开产品；同步进程枚举与taskkill设置2秒超时 | capture-shot-drive-control：`E-r4-R3I3 正常回复和停止均移除请求计时器；早停/重复登记/晚登记不留下进程`；`源码守卫：独立Node看门狗、不依赖helper stop、枚举和清场有超时`；原drive隔离/无调试器/BOM测试保留 |

窗口**持续**被注入destroy失败时，程序不能宣称它已消失：结果失败、零OCR，finally重试后仍未关闭则保留登记。测试解除该注入后发下一请求，验证先清理原窗口再开始新会话，最后所有框选窗销毁。瞬时失败则finally第二次destroy成功。兜底用于接住错误和继续其他窗口的清理，不将失败伪装成取消或成功。

### 14.2 红绿日志与变异（实测）

- `red-r3i1-control.log`：原关窗错误行为有4条断言失败；新控制模块尚未存在也导致导入失败，二者如实区分，不能把缺模块视为隐私逻辑被证明有错。
- `red-driver-privacy.log`：控制模块已存在时，驱动的屏幕PNG路径和独立看门狗源码守卫实际变红，2失败/37通过。
- `red-final-restore.log`：finally恢复小窗失败仍返回成功，1失败/22通过；补修后通过。
- `green-r3i1-drive.log`：相关5文件48项通过；最终完整相关测试结果见14.3。后续加强的两个看门狗协议测试未逐条单独留修改前红，不扩大TDD证据。
- `mutation-R3I1.log`：按要求恢复“先删selectors，再guard destroy、不给failed”，P3开/关和持续失败三例变红。`mutation-summary.json`记录exit1、killed/restored=true，finally逐字节恢复并核SHA256；最终自检再次核对恢复后的文件哈希。

**既有断言变化按实际填写**：原drive“含180000”改为要求独立watchdog入口且不含180000，170000毫秒边界改用假时钟动态断言。原r3恢复异常“cancelled”改为更严格的“capture-failed”，对应本次错误不得冒充正常结果的修正规格；无skip或放宽诊断、隐私、焦点、取消、尺寸、权限、释放断言。全部时序回归使用假时钟，没有加长真实等待；本地服务仍用safe-listen。

### 14.3 最终门槛与自检（实测）

| 门槛 | 最终结果与日志（r4根目录） |
| --- | --- |
| npm run typecheck | exit0；typecheck.log及exit元数据，含架构边界与全部TS |
| npm test | exit0；core1158/1158、renderer/main1293/1293（80文件）；test.log；较r3新增13条renderer/main测试，core不变 |
| npm run lint | exit0；0错误63警告，与基线相同且≤65；lint.log |
| npm run docs:check | exit0；216篇Markdown、断链0；docs-check.log及exit元数据 |
| git diff --check | exit0；diff-check.log及exit元数据；未跟踪新文件亦经逐行尾随空白检查 |
| 新/相关测试连跑30轮 | 每轮core107＋renderer/main87（12文件），全部exit0；repeat-summary.json及逐轮日志；最终文件复制为green-related-core.log和green-related-renderer.log |
| 全量build连跑2轮 | 两轮exit0；build-1.log、build-2.log及exit元数据；仅构建，不pack/不运行 |
| 指定R3I1变异 | 3失败/20通过，exit1；mutation-R3I1.log；killed/restored及最终哈希核对见mutation-summary.json/final-audit.json |
| 驱动静态检查 | 3个mjs的Node --check通过，PowerShell AST错误0、executed=false；drive-grid-parse.json；未编译/执行助手或看门狗 |

- [x] 只在指定副本修改授权文件；r4新增控制模块/看门狗和测试用途已补第10节，最终状态与统计见14.5。
- [x] 日志放r4，进程cwd为r4/cwd，npm均--prefix副本；只读结尾/错误，30轮只读汇总。
- [x] R3I1变异已抓住、逐字节恢复；未改变任何禁碰路径、RPC清单或ai-guard快照；node_modules联接未动。
- [x] 全部门槛、相关测试30轮、全量build两轮已通过；未pack或运行构建产物。
- [x] 无真实AI、同步、WebDAV、key查找或正式/开发库读写；无安装依赖、npx或commit/push/reset/stash/clean/checkout。
- [x] 本轮未上屏、未取图或模拟键鼠；既有18张图片保留，不声称新版界面证据齐全。实际层级/多屏/硬截止与隐藏窗口两主题取证见第9节。
- [x] 终验报告只读、SHA256不变；不写长期记忆；任务测试进程最终为0。

### 14.4 静态推断与未测边界

**静态确认**：关窗错误在选择后至OCR之间传播，finally仍有清理责任；默认诊断关闭不写stdout。驱动每次入口fresh核对、helper无屏幕图片Save路径、看门狗是独立Node进程，助手卡住不影响其计时。只有计数/阶段/判定等元数据落盘，真屏位图只在局部内存比对。

**实测范围**：fake BrowserWindow故障注入、假时钟/假进程函数调用、Node语法与PowerShell AST（executed=false）及各门槛。未启动看门狗、helper、产品或驱动，未运行taskkill；没有声称真实Windows在180秒内一定已清场，也没有把抽样证明写成全部产品像素逐一校验。WindowFromPoint/真实遮挡与实际进程树终止由第9节第11项集中验证。新版两主题证据由产品隐藏窗口capturePage获取，不在这个驱动里做。

r4当时RB1按复验2定责，RB3修复保留、实机复核未做，235×44身份未知。复验4再次确认RB1通过，框选取消无callback-error，并确认235×44属于搜狗，最新证据见第15节；RM5/RM7持续尺寸漂移及首次±1冗余纠正仍为既有遗留，本轮未擅改。规则parse.ts误判和识别增强继续留后续独立任务。

### 14.5 r4最终工作区清单

`git status --short`（含首轮/r1～r3保留改动；终验报告是既有只读未跟踪文件）：

```text
 M app/src/capture/CaptureApp.tsx
 M app/src/capture/ai.ts
 M app/src/capture/capture.css
 M app/src/components/icons.tsx
 M app/src/lib/ipc-transport.ts
 M build/capture.mjs
 M build/esbuild.mjs
 M core/src/capture/ai.ts
 M core/test/capture-ai.test.ts
 M main/src/capture-window.ts
 M main/src/main.ts
 M main/src/preload.ts
 M main/test/capture-topmost.test.ts
 M vite.config.ts
?? app/capture-shot.html
?? app/src/capture-shot/
?? app/src/capture/fail.ts
?? app/src/capture/shot.ts
?? app/test/capture-shot.test.tsx
?? build/capture-p2e-control.mjs
?? build/capture-p2e-drive.mjs
?? build/capture-p2e-helper.ps1
?? build/capture-p2e-seed.mjs
?? build/capture-p2e-watchdog.mjs
?? build/capture-p2e.mjs
?? core/src/capture/fragment.ts
?? core/src/capture/shot-selection.ts
?? core/src/capture/shot.ts
?? core/src/capture/time-evidence.ts
?? core/test/capture-shot-contract.test.ts
?? core/test/capture-time-evidence.test.ts
?? core/test/time-evidence-scan.test.ts
?? docs/history/p2/P2-线E-截图识别-交付说明.md
?? docs/history/p2/P2-线E-截图识别-终验报告.md
?? main/src/capture-shot-debug.ts
?? main/src/capture-shot-geometry.ts
?? main/src/capture-shot-ipc.ts
?? main/src/capture-shot-layout.ts
?? main/src/capture-shot-preload.ts
?? main/src/capture-shot-service.ts
?? main/src/capture-shot-window.ts
?? main/test/capture-shot-abort.test.ts
?? main/test/capture-shot-debug.test.ts
?? main/test/capture-shot-drive-control.test.ts
?? main/test/capture-shot-drive.test.ts
?? main/test/capture-shot-geometry.test.ts
?? main/test/capture-shot-ipc.test.ts
?? main/test/capture-shot-layout.test.ts
?? main/test/capture-shot-security.test.ts
?? main/test/capture-shot-window.test.ts
?? main/test/capture-shot.test.ts
?? main/test/capture-window-lifecycle.test.ts
```

`git diff --stat`（不包含未跟踪新文件；逐文件用途见第10节及14.1）：

```text
 app/src/capture/CaptureApp.tsx    | 36 ++++++++++++++++++++++++++++++------
 app/src/capture/ai.ts             |  5 ++---
 app/src/capture/capture.css       |  6 ++++++
 app/src/components/icons.tsx      |  1 +
 app/src/lib/ipc-transport.ts      |  4 ++++
 build/capture.mjs                 | 23 +++++++++++++++++++++--
 build/esbuild.mjs                 |  1 +
 core/src/capture/ai.ts            | 18 ++++++++----------
 core/test/capture-ai.test.ts      | 22 ++++++++++++----------
 main/src/capture-window.ts        | 35 ++++++++++++++++++++++-------------
 main/src/main.ts                  |  3 ++-
 main/src/preload.ts               |  6 ++++++
 main/test/capture-topmost.test.ts |  4 +++-
 vite.config.ts                    |  1 +
 14 files changed, 119 insertions(+), 46 deletions(-)
```

## 15. 返工 r5

依据终验报告“复验4·实机”、`concentrated-real/evidence-1791168362423/results.json`及其`drive-b.log`。本轮证据目录`D:\CCSwitch\claude\agent-tmp\p2e\r5\`；原分支/HEAD不变，改动未提交。实施只做Node/Vitest/静态检查和构建，不启动Electron、产品、驱动/helper/watchdog，不上屏、截屏或模拟键鼠。

### 15.1 实机事实与问题编号 → 修改 → 测试

**复验方实测，非本轮实施方上屏**：RB1再通过，单屏100%框选6秒11次心跳、真实Esc有cancel/end；235×44的SoPY_Status已由搜狗组件归属证据查明，非本线业务窗口。取消后editFocused=false、focusedName=随手记，是R4RB1直接失败条件；没有callback-error，不宣称旧销毁异常复发。隔离目录仍在是R4RI1事实，旧代码cwd及disarm顺序是静态线索，缺少原rm异常正文，不能说已证明唯一根因。

| 编号 | 修改与边界 | 对应测试 |
| --- | --- | --- |
| **R4RB1 主进程** | restore按show→置顶→原生focus→检查窗口/contents存活→发送capture-shot:focus。取消、完成、失败的收尾都通过restore，不新增页面RPC；发送异常仍按r4契约返回capture-failed，不吞成成功 | capture-shot-window：`E-r5-R4RB1 cancel/complete/failure 收尾原生focus后向存活页面发送输入框焦点通知`三例，断言通知及原生focus先于发送；严格销毁替身与原生命周期测试保留 |
| **R4RB1 页面** | preload只增加main→页面的窄订阅，卸载退订。页面通知入口检查alive、input.isConnected和reading；已卸载/读取中忽略通知。通知及截图流程结束统一调用restoreInputFocus/focusSeq，DOM effect执行focus与setSelectionRange到原话末尾；原读回的单独增序号并入这条路径 | capture-shot：`E-r5-R4RB1 原生恢复通知自身即可恢复DOM焦点，不依赖IPC结果先返回`；`cancelled/capture-failed 后主进程通知恢复真实DOM焦点及原话末尾`两例；`读取时忽略焦点通知；取消后再通知才恢复末尾，不接收卸载后的迟到通知` |
| **R4RB1 读取失败相邻路径** | main收尾通知可能早于invoke结果返回，此时页面仍reading，按规格忽略。useCaptureShot在本次流程结束/主动取消、恢复可编辑状态后也调用同一个focusSeq路径，防止OCR失败只结束只读却仍无DOM焦点；卸载或过期结果不触发 | capture-shot：`E-r5-R4RB1 OCR读取失败时忽略在途通知，结束读取后仍恢复输入框焦点与末尾`；原E-r1-D5成功读回末尾测试保留 |
| **R4RI1 清理顺序** | 独立watchdog cwd改到本轮evidence目录（iso外）。产品0且helper退出才disarm，等待watchdog exit后再进入最多5次、间隔1秒的删除重试；确认本轮绝对目录仍在concentrated-real内才rmSync。不解除仍需保护的在途进程树 | drive-control：`E-r5-R4RI1 先disarm并等看门狗exit，之后才能删除隔离目录`；假进程挂起时remove0，emit exit后才remove1；驱动源码守卫确认cwd:EV及实际调用公共清理路径 |
| **R4RI1 错误结果** | watch未退出/通道错误则不删目录，保留watchdogError；产品/helper未退不disarm。每次删除错误正文保存在removeErrors，最终失败还写isolatedDirError、isolatedDirRemoved=false及exitCode1；不只吞异常后记布尔值 | drive-control：`E-r5-R4RI1 删除重试成功与永久失败都保留错误正文，计时器清完`；`看门狗不退出或通道断开就不删；产品/助手未退也不能解除硬截止`；覆盖EPERM、EBUSY正文、EPIPE、5秒等待超时及监听/计时器归零 |
| **另一个524×181窗口** | 静态定位高度疑似早上汇总提醒卡，证据与限制见15.2。helper只在产品PID枚举内读静态窗口标题并映射固定角色，输出productRole而不输出标题正文。S2b/fresh和fg均留handle/class/owner/rect/role，下一轮能对应具体HWND | drive-control：`E-r5-R4RI1 实际驱动调用清理公共路径，watchdog cwd在iso之外；未知窗下轮记录产品角色`（静态源码守卫）；未运行或编译helper C#，真实归属待第9节第2项 |

DOM测试先把焦点移到工程按钮或blur，且把选区设在开头，再检查document.activeElement（toHaveFocus）、selectionStart/End和原话完整保留；不是仅检查调用了focus函数。读取中的通知被明确忽略，取消/失败结束后重新定位；卸载后迟到通知不调用旧DOM。没有改截图像素、日期/规则识别、AI权限、撤回或持久化协议。

### 15.2 两个窗口的结论（实测来源与静态推断分开）

**已由复验方实测确认**：235×44、handle4524142、SoPY_Status属于搜狗状态辅助窗。报告用本机Sogou UIPlugin/SGTool/SogouCloud中UTF-16精确类名与组件版本确认，不是通过尺寸猜测；本轮只读取报告和结果JSON，未去读安装的二进制或输入内容。

**静态推断，未完全定责**：另一handle23663050是产品PID下的Chrome_WidgetWin_1，S2b/S4/取消后仍可见。当前reminder-service的morning宽500、CARD_BLEED12，窗口总宽500+24=**524**；#place在1920宽工作区上的x为1920−16−500−12=**1392**，与实机一致。其底边847+181=1028，如果工作区高1032则正好符合底部CARD_EDGE16/出血12定位，但本轮结果没有直接提供workArea高度，不能把推算值当实测。提醒服务启动3秒后调度也解释了该窗口晚于主窗唤起出现。

主窗正常最小尺寸1024×640，随手记固定688宽，框选当前1920×1080，均不匹配524×181；提醒卡是代码中直接匹配524宽/右下定位的工厂。**仍缺该HWND对应reminder.html/标题的现场证据**，所以只写“高度疑似早上汇总提醒卡”，不根据Chrome类名断言是错误框，不擅改提醒功能。新helper角色白名单从app/index.html、capture.html、reminder.html、capture-shot.html的静态标题导出main/capture/reminder/selector；未知保持unknown，SoPY_Status记ime-sogou，原话/图像/其他应用标题不回传。集中复验用新的productRole与handle对应确认。

### 15.3 红绿与变异（本轮实测）

- `red-focus-cleanup.log`：3文件10失败/41通过；主进程缺通知、DOM焦点失败及驱动cwd/清理接入守卫均变红。清理函数当时未实现，纯函数用例的“函数不存在”失败单列，不冒充已复现真实Windows目录锁。
- `red-reading-failure-focus.log`：修复通知后补测OCR失败通知早到的问题，1失败/13通过；补终态统一focus路径后通过。
- `green-focus-cleanup.log`：5文件58项通过（随后加的通知独立DOM用例包含在最终相关99项中）。通知独立用例是后续加强，通过页面通知变异验证，不声称每个补充用例都单独先红。

| 变异 | 实测结果与日志 |
| --- | --- |
| 删除主进程capture-shot:focus发送 | 3失败/23通过、exit1；mutation-R4RB1-main-notification.log |
| 删除页面通知入口的focus响应 | 真实DOM“通知自身恢复焦点”失败，1失败/14通过、exit1；mutation-R4RB1-page-notification.log |
| 去掉等watchdog退出的await | 顺序/未退出拒删两例失败，2失败/10通过、1个变异导致的未处理错误、exit1；mutation-R4RI1-wait-exit.log。正常最终源码无该错误 |

每个变异精确命中一次，finally从原字节恢复，SHA256核一致；`mutation-summary.json`记录三个killed/restored=true，`final-audit.json`再次核当前文件哈希。没有留变异版或跳过失败测试。原断言未放宽，仅增强通知/真实DOM/清理顺序与错误结果；采用假时钟、固定2026-10-04业务日期，HTTP仍用safe-listen。

### 15.4 门槛和标准自检（本轮实测）

| 门槛 | r5最终结果 | 日志 |
| --- | --- | --- |
| `npm run typecheck` | exit0 | typecheck.log |
| `npm test` | exit0；core1158/1158、renderer/main1305/1305（80文件）；r5新增12条 | test.log |
| `npm run lint` | exit0；0错误、63警告（≤65） | lint.log |
| `npm run docs:check` | exit0；无断链 | docs-check.log |
| `git diff --check`及未跟踪文件空白扫描 | exit0；新增尾空白0，基线main.ts既有空白单列 | diff-check.log / final-audit.json |
| 相关新测试连跑30次 | 30/30；每轮core107及renderer/main99，全部exit0 | repeat-summary.json / green-related-*.log |
| 全量`npm run build`连续2轮 | 2/2 exit0；包括typecheck/test/esbuild/vite，未pack或运行产物 | build-1.log / build-2.log |
| 3项变异 | 全部exit1、killed/restored且当前哈希核一致 | mutation-summary.json / final-audit.json |
| 驱动/控制/看门狗Node语法、helper PowerShell AST | 语法通过、AST0错误，helper executed=false（未编译C#） | drive-grid-parse.json |
| 最终范围/进程/报告核验 | 分支codex/p2-capture-shot、HEAD83b6705；禁止路径diff空、任务进程0、报告SHA256不变 | final-audit.json |

- [x] 只在指定副本、原分支实施；逐文件原因在第10节和15.1，最终状态/diff统计见15.6；禁止路径diff为空。
- [x] 日志在r5，cwd为r5/cwd，npm --prefix副本；只查看结尾与失败摘要，30轮只看汇总。
- [x] 先红后绿、变异复原、DOM/时序断言真实；未修改已有业务日期、权限、撤回、RPC清单、ai-guard快照；未装依赖/使用npx，node_modules联接不动。
- [x] typecheck/test/lint/docs/diff门槛、30轮相关测试和2轮全量build均通过；不pack，不运行产物。
- [x] 不启动任何窗口/Electron/驱动/helper/watchdog，不截真实屏幕，不模拟键鼠；旧图保留，新版焦点和目录清理等实机项待第9节集中安排，不冒充实机通过。
- [x] 无真实AI/key/同步/WebDAV，没有读/复制正式或开发库；没有Git写操作或持久记忆写入。
- [x] 终验报告只读、SHA256不变；本轮任务测试进程最终0。复验4遗留iso本轮未打开/复制/删除，不声明上一轮清场已全部完成。

### 15.5 证据边界

实测是Node/Vitest、假进程/假时钟、三项变异、门槛与构建；静态是原生focus通知顺序、窗口身份推断和helper角色代码。Node语法及PowerShell AST检查通过，helper executed=false；未编译C#。r5没有再次上屏，焦点/清理修复需要下一轮产品路径验证；不能把fake BrowserWindow的focus调用或fake exit当成真实Windows成功。RB1及搜狗身份采用独立复验4证据，其他未测状态按第9节列全。

### 15.6 r5最终工作区清单

`git status --short`（含之前未提交改动；终验报告是既有只读未跟踪文件）：

```text
 M app/src/capture/CaptureApp.tsx
 M app/src/capture/ai.ts
 M app/src/capture/capture.css
 M app/src/components/icons.tsx
 M app/src/lib/ipc-transport.ts
 M build/capture.mjs
 M build/esbuild.mjs
 M core/src/capture/ai.ts
 M core/test/capture-ai.test.ts
 M main/src/capture-window.ts
 M main/src/main.ts
 M main/src/preload.ts
 M main/test/capture-topmost.test.ts
 M vite.config.ts
?? app/capture-shot.html
?? app/src/capture-shot/
?? app/src/capture/fail.ts
?? app/src/capture/shot.ts
?? app/test/capture-shot.test.tsx
?? build/capture-p2e-control.mjs
?? build/capture-p2e-drive.mjs
?? build/capture-p2e-helper.ps1
?? build/capture-p2e-seed.mjs
?? build/capture-p2e-watchdog.mjs
?? build/capture-p2e.mjs
?? core/src/capture/fragment.ts
?? core/src/capture/shot-selection.ts
?? core/src/capture/shot.ts
?? core/src/capture/time-evidence.ts
?? core/test/capture-shot-contract.test.ts
?? core/test/capture-time-evidence.test.ts
?? core/test/time-evidence-scan.test.ts
?? docs/history/p2/P2-线E-截图识别-交付说明.md
?? docs/history/p2/P2-线E-截图识别-终验报告.md
?? main/src/capture-shot-debug.ts
?? main/src/capture-shot-geometry.ts
?? main/src/capture-shot-ipc.ts
?? main/src/capture-shot-layout.ts
?? main/src/capture-shot-preload.ts
?? main/src/capture-shot-service.ts
?? main/src/capture-shot-window.ts
?? main/test/capture-shot-abort.test.ts
?? main/test/capture-shot-debug.test.ts
?? main/test/capture-shot-drive-control.test.ts
?? main/test/capture-shot-drive.test.ts
?? main/test/capture-shot-geometry.test.ts
?? main/test/capture-shot-ipc.test.ts
?? main/test/capture-shot-layout.test.ts
?? main/test/capture-shot-security.test.ts
?? main/test/capture-shot-window.test.ts
?? main/test/capture-shot.test.ts
?? main/test/capture-window-lifecycle.test.ts
```

`git diff --stat`（不含未跟踪新文件；各文件原因见第10节及15.1）：

```text
 app/src/capture/CaptureApp.tsx    | 48 +++++++++++++++++++++++++++++++++------
 app/src/capture/ai.ts             |  5 ++--
 app/src/capture/capture.css       |  6 +++++
 app/src/components/icons.tsx      |  1 +
 app/src/lib/ipc-transport.ts      |  5 ++++
 build/capture.mjs                 | 23 +++++++++++++++++--
 build/esbuild.mjs                 |  1 +
 core/src/capture/ai.ts            | 18 +++++++--------
 core/test/capture-ai.test.ts      | 22 ++++++++++--------
 main/src/capture-window.ts        | 35 +++++++++++++++++-----------
 main/src/main.ts                  |  3 ++-
 main/src/preload.ts               | 10 ++++++++
 main/test/capture-topmost.test.ts |  4 +++-
 vite.config.ts                    |  1 +
 14 files changed, 135 insertions(+), 47 deletions(-)
```

## 16. 返工 r6

依据终验报告“复验5·代码”R5I1。R4RB1焦点归还、R4RI1清理顺序已由独立方代码复验通过，Windows实机结果仍待验。本轮只修集中验证驱动与隔离seed，不改提醒产品行为。证据在`D:\CCSwitch\claude\agent-tmp\p2e\r6\`，cwd为其`cwd`，所有npm均以`--prefix`指向指定副本。未启动产品/Electron/驱动/helper/watchdog入口，未上屏、截图或模拟输入。

### 16.1 R5I1问题 → 修改 → 测试

| 项目 | 修改与证据边界 | 对应测试（均带E-r6-R5I1编号） |
| --- | --- | --- |
| 今天已提醒 | 新建隔离库、产品启动前调用既有`markMorningShown(db,Date.now())`（同一nowMs），再调用产品`todayKey`与`morningDue`读回。seed证据输出`reminders:{businessDay,morningLast,morningDue:false}`；不写死日期、不用机器本地日。四个固定时间用真实临时空库验证，并断言items为0 | `core/test/capture-shot-seed.test.ts`：`seed预置并读回+08业务日`四例，覆盖旧实机时间、业务午夜、月末/跨年；`跨业务日启动必须拒绝旧seed并重建隔离计划` |
| 跨日纪律 | 产品启动前、每次进入框选前检查seed业务日；跨日或读回不符立即停止，不沿用旧库补写下一天。下一次集中时段重新生成全新的iso计划 | 同上跨业务日用例；roles文件驱动接入守卫核对`assertSeedBusinessDay` |
| 其他启动提醒 | 静态检查`main/src/reminder-service.ts`调度：现有按日已提醒标记只有早上汇总，没有晚间汇总/类似标记；due/missed/snooze/renotify依赖事项/账本，新隔离库为空，不伪造无事项的已响记录。没有改设置或关闭提醒功能 | seed四例均确认items=0；“没有其他按日标记”是源码检查结论，不冒充现场验证 |
| 满屏判定 | 公共纯函数只看已按角色确认的selector HWND，同时核对PID、角色、各显示器实际bounds四边±1像素；缺失、未知HWND、换角色或尺寸超差都失败。其他产品窗保留handle/rect/productRole，提醒/unknown等使前置检查停止；几何结果与停止决定分开 | `main/test/capture-shot-drive-roles.test.ts`：`满屏selector加提醒卡仍满屏；提醒卡单列且前置检查必须停止`、`只有已确认满屏selector通过；±1像素容差仍保留`、`selector不满屏、缺失、未确认或角色被换都失败`、`多屏selector逐HWND匹配实际屏幕，不能借其他满屏窗补齐` |
| 搜狗与小窗 | 精确类名`SoPY_Status`单列为imeWindows，和reminder不同；非产品的该窗不污染selector几何或业务窗前置状态。其他小窗不能按尺寸一刀切忽略；原fresh隐私检查保持原门槛，输入法或其他应用遮挡仍可能导致隐私拒绝 | `非产品SoPY_Status单列、不干扰框选；其他小窗不能一刀切忽略`（同时覆盖只有IME时不伪造“存在selector”） |
| 前台和真实输入目标 | helper只回传固定角色/PID/根HWND/尺寸等元数据，不回传标题正文；按键核对前台，点击核对落点，拖选核对两者。JS验证角色及已登记selector HWND后才发送targetHandle；helper执行前再比对实际根HWND/PID，变化即拒绝、整轮停止。刻意失焦后点击可以命中selector，不能把其他前台当成按键目标 | `前台/输入同时核对PID、角色和确认过的selector HWND`、`键盘核对前台角色，点击核对落点角色，拖选同时核对落点及前台`；`实际驱动/助手接入角色和HWND守卫，不再使用全体ws.every`（静态接入守卫） |

纯函数用`[满屏selector,524×181reminder]`得到full=true、reminder单列、preflightOk=false，证明不会把提醒卡的尺寸当成RB2失败；实际驱动在前置阶段发现它就记录并停止，不继续操作。确认selector后同一轮只认这些HWND；RB2结束分支保留既有“产品已取消”结果，未结束时才核对selector几何。前台身份单独记录，不把失焦几何验证擅改成“操作系统必须重新授予前台”。

**身份仍是静态推断**：旧524×181、HWND23663050高度疑似早上汇总卡，原来的尺寸、坐标、+08:00时间及bootTick线索见15.2及终验R5.4。预置后该卡预期不再出现，因此不能声称旧HWND已经实机证实；本轮没有取得任何新Windows身份数据。

### 16.2 先红后绿及指定变异（本轮Node/Vitest实测）

- `red-core.log`：5/5失败，其中四例真实临时库缺少`reminder_morning_last`，跨日守卫不存在；没有先改产品或seed再冒充先红。
- `red-renderer.log`：新增7例失败，原有14例通过；新增角色接口不存在及驱动未接入属于缺能力的断言失败，**不是已跑真实桌面的失败**。
- `red-input-edges-renderer.log`：补充输入落点/前台区分及累计边缘超差用例，2失败、20通过；core仍5/5通过。随后修复公共输入检查与四边比较。
- `green-final-core.log`：5/5通过；`green-final-renderer.log`：3文件22/22通过。新用例13项，原有断言未放宽。

| 变异 | 实测结果与日志 |
| --- | --- |
| 恢复旧`ws.every`全体产品窗口宽高判定 | 5失败/3通过，exit1；其中selector+reminder的full=true断言失败。`mutation-R5I1-ws-every.log` |
| 去掉seed中的`markMorningShown` | 四个实际seed用例失败、跨日纯函数用例通过，exit1；seed立即报“已提醒预置读回不符”。`mutation-R5I1-without-morning-mark.log` |

每个变异精确命中一次，在finally从原字节恢复并核SHA256；`mutation-summary.json`记录killed/restored，最终`final-audit.json`再核当前文件。测试日期固定，节点测试用mock Date.now；没有真实等待。临时库只由测试新建，用完关闭并验证删除目标仍在指定测试根下；没有读取历史iso或正式/开发库。

### 16.3 门槛与标准自检

| 门槛 | r6最终结果 | 日志 |
| --- | --- | --- |
| `npm run typecheck` | exit0；架构边界通过 | typecheck.log |
| `npm test` | exit0；core1163/1163、renderer/main1313/1313（81文件）；新增13项 | test.log |
| `npm run lint` | exit0；0错误、63警告（≤65） | lint.log |
| `npm run docs:check` | exit0；断链0 | docs-check.log |
| `git diff --check`和新文件尾空白扫描 | exit0；新增尾空白0，基线main.ts旧空白单列 | diff-check.log / final-audit.json |
| 新测试连跑30次 | 30/30；每轮core5及renderer/main22，均exit0 | repeat-summary.json |
| 全量build连续2轮 | 2/2 exit0；包含typecheck/test/esbuild/vite，不pack或运行产物 | build-1.log / build-2.log |
| 两项指定变异 | 均exit1、killed/restored且当前SHA256核一致 | mutation-summary.json / final-audit.json |
| Node语法、helper PowerShell AST | 通过、AST0错误；入口executed=false，未运行C# | drive-grid-parse.json |
| 最终范围/进程/报告核对 | 禁止路径diff空、任务进程0、seed临时库目录0、报告SHA256不变 | final-audit.json |

- [x] 本轮实现只改build目录的seed/control/drive/helper和两个回归测试文件；逐文件原因已补第10节，状态/stat附16.5，禁止路径diff为空。未改core schema、提醒产品代码、日期解析、同步/remote/core-ai行为、权限撤回或RPC清单。
- [x] 未commit/push/reset/stash/clean/checkout，未安装依赖或使用npx，node_modules联接保留。
- [x] 红/绿/变异日志完整，既有断言不放宽；业务日固定覆盖午夜/跨年，API复用产品todayKey而非自己算时区。
- [x] 日志在r6，进程cwd在临时目录；全量日志只看结尾/报错，30轮只看汇总。构建只构建，不pack或运行产物。
- [x] 无任何上屏、真实截图、模拟输入、真实AI/key、同步或WebDAV；没有打开/复制正式库/开发库；历史iso没有打开/删除。
- [x] 本轮没有产品界面变化，也没有新增图片；系统焦点、真实HWND、两主题及新版清理仍待第9节，不能用纯函数测试代替Windows实机。
- [x] 最终任务测试进程0、报告SHA256未变、变异源码复原，临时seed数据库均已清理；复验4旧iso残留未冒称已处理。

### 16.4 静态与实测边界

实测：Node临时库预置/读回、Vitest纯窗口数据、两项变异、30轮、静态门槛及2轮build。静态：调度没有晚间按日标记、驱动及helper输入守卫接入。Node语法和helper PowerShell AST通过；没有启动或编译运行helper C#，Win32返回的实际标题映射/PID/根HWND、产品前台和清理仍需集中验证。R4RB1/R4RI1只按复验5结论写“代码通过”；RB1及搜狗身份仍引用复验4既有实机证据。

### 16.5 r6最终工作区清单

`git status --short`（含本线此前未提交改动及只读终验报告）：

```text
 M app/src/capture/CaptureApp.tsx
 M app/src/capture/ai.ts
 M app/src/capture/capture.css
 M app/src/components/icons.tsx
 M app/src/lib/ipc-transport.ts
 M build/capture.mjs
 M build/esbuild.mjs
 M core/src/capture/ai.ts
 M core/test/capture-ai.test.ts
 M main/src/capture-window.ts
 M main/src/main.ts
 M main/src/preload.ts
 M main/test/capture-topmost.test.ts
 M vite.config.ts
?? app/capture-shot.html
?? app/src/capture-shot/
?? app/src/capture/fail.ts
?? app/src/capture/shot.ts
?? app/test/capture-shot.test.tsx
?? build/capture-p2e-control.mjs
?? build/capture-p2e-drive.mjs
?? build/capture-p2e-helper.ps1
?? build/capture-p2e-seed.mjs
?? build/capture-p2e-watchdog.mjs
?? build/capture-p2e.mjs
?? core/src/capture/fragment.ts
?? core/src/capture/shot-selection.ts
?? core/src/capture/shot.ts
?? core/src/capture/time-evidence.ts
?? core/test/capture-shot-contract.test.ts
?? core/test/capture-shot-seed.test.ts
?? core/test/capture-time-evidence.test.ts
?? core/test/time-evidence-scan.test.ts
?? docs/history/p2/P2-线E-截图识别-交付说明.md
?? docs/history/p2/P2-线E-截图识别-终验报告.md
?? main/src/capture-shot-debug.ts
?? main/src/capture-shot-geometry.ts
?? main/src/capture-shot-ipc.ts
?? main/src/capture-shot-layout.ts
?? main/src/capture-shot-preload.ts
?? main/src/capture-shot-service.ts
?? main/src/capture-shot-window.ts
?? main/test/capture-shot-abort.test.ts
?? main/test/capture-shot-debug.test.ts
?? main/test/capture-shot-drive-control.test.ts
?? main/test/capture-shot-drive-roles.test.ts
?? main/test/capture-shot-drive.test.ts
?? main/test/capture-shot-geometry.test.ts
?? main/test/capture-shot-ipc.test.ts
?? main/test/capture-shot-layout.test.ts
?? main/test/capture-shot-security.test.ts
?? main/test/capture-shot-window.test.ts
?? main/test/capture-shot.test.ts
?? main/test/capture-window-lifecycle.test.ts
```

`git diff --stat`（不包含未跟踪新文件）：

```text
 app/src/capture/CaptureApp.tsx    | 48 +++++++++++++++++++++++++++++++++------
 app/src/capture/ai.ts             |  5 ++--
 app/src/capture/capture.css       |  6 +++++
 app/src/components/icons.tsx      |  1 +
 app/src/lib/ipc-transport.ts      |  5 ++++
 build/capture.mjs                 | 23 +++++++++++++++++--
 build/esbuild.mjs                 |  1 +
 core/src/capture/ai.ts            | 18 +++++++--------
 core/test/capture-ai.test.ts      | 22 ++++++++++--------
 main/src/capture-window.ts        | 35 +++++++++++++++++-----------
 main/src/main.ts                  |  3 ++-
 main/src/preload.ts               | 10 ++++++++
 main/test/capture-topmost.test.ts |  4 +++-
 vite.config.ts                    |  1 +
 14 files changed, 135 insertions(+), 47 deletions(-)
```

## 17. 返工 r7

依据终验报告“复验6·实机”R6RB1。框选窗满屏且在前台时再按随手记全局快捷键，`CaptureService.toggle()` 把因截图隐藏的小窗重新 show/置顶/focus，抢走框选窗前台。本轮只改产品快捷键守卫、截图会话收尾顺序，以及驱动隔离库暂存预置；不改提醒产品行为。证据在 `D:\CCSwitch\claude\agent-tmp\p2e\r7\`，cwd 为其 `cwd`，所有 npm 均以 `--prefix` 指向指定副本。未启动产品/Electron/驱动/helper/watchdog 入口，未上屏、截图或模拟输入。

### 17.1 R6RB1 问题 → 修改 → 测试

| 项目 | 修改与证据边界 | 对应测试 |
| --- | --- | --- |
| **框选中快捷键** | `toggle` 入口查询 `CaptureShotService.isSelecting()`（`#sessions` 里 phase≠reading）。为真则不 show/hide 小窗、不 cancel/结束会话；框选窗未销毁则 `focus()` 一次，不改尺寸、不重新满屏。读取中 phase=reading，守卫不生效，快捷键仍收起小窗（既有 `hidden()` 断开） | `main/test/capture-shot-shortcut.test.ts`：`E-r7-R6RB1 会话进行中调toggle`、`读取中toggle仍收起小窗` |
| **唯一状态源** | 不另存布尔量。装配 `shotSession: shots`，`isSelecting`/`refocusSelectors` 都读截图服务已有会话和框选窗登记 | 同上装配源码守卫；`isSelecting():boolean{` 含 `session.phase!=='reading'` |
| **异常收尾** | finally 先关框选窗、再 restore、最后无条件 `#sessions.delete`。失败、超时、框选窗被关、restore 抛错都不能卡住快捷键 | `failure/timeout/selector-closed/restore-throw 异常收尾后toggle恢复原来的开合`；`框选窗已销毁、会话未清时toggle不抛错、不显示小窗` |
| **托盘/菜单** | 托盘只开合主窗口，不引用 CaptureService。主进程 RPC 仅 settings/configure/record/state/saveState/hide，没有 show/toggle。`show()` 只从 `toggle()` 进入。守卫只加在 toggle 入口 | 源码守卫：tray 无 CaptureService；main 无 `captureSvc?.show/toggle` |
| **驱动暂存** | 启动时往隔离库 `capture_state` 写入与 `serializeState` 相同的 JSON，原话「测试原话 r7」，读回后写入 seed.capture | `core/test/capture-shot-seed.test.ts` 纯函数与四例库读回；vitest `restoreState` 读回非空原话 |

会话从 hide 开始到 restore 完成为止 `isSelecting` 为真。读取阶段小窗已回来，快捷键恢复开合。

### 17.2 先红后绿及指定变异（本轮 Node/Vitest 实测）

- `red-core.log`：5 失败/1 通过；`seedCaptureState` 不存在，隔离库没有 capture 证据。
- `red-renderer.log`：10/10 失败；`isSelecting` 不是函数，toggle 未守卫，seed 函数缺失。
- `green-core.log`：6/6 通过；`green-renderer.log`：10/10 通过。

| 变异 | 实测结果与日志 |
| --- | --- |
| 去掉守卫（`isSelecting` 条件恒假） | 2 失败/8 通过，exit 1；会话中 toggle 调用了 show，框选窗已毁时也显示小窗。`mutation-R6RB1-no-guard.log` |
| 守卫只在正常结束时清会话 | 4 失败/6 通过，exit 1；failure/timeout/selector-closed/restore-throw 之后 `isSelecting` 仍为真。`mutation-R6RB1-clear-only-ok.log` |
| 去掉 `focus` | 1 失败/9 通过，exit 1；会话中框选窗未被 focus。`mutation-R6RB1-no-focus.log` |

每个变异精确命中一次，finally 从原字节恢复并核 SHA256；`mutation-summary.json` 记录 killed/restored。假窗口、无真实桌面。

### 17.3 门槛与标准自检

| 门槛 | r7 最终结果 | 日志 |
| --- | --- | --- |
| `npm run typecheck` | exit 0 | typecheck.log |
| `npm test` | exit 0；core 1164/1164、renderer/main 1323/1323（82 文件）；新增 11 项 | test.log |
| `npm run lint` | exit 0；0 错误、64 警告（≤65） | lint.log |
| `npm run docs:check` | exit 0；断链 0 | docs-check.log |
| `git diff --check` | exit 0 | diff-check.log |
| 新测试连跑 30 次 | 30/30；每轮 core 6 及 renderer/main 10，均 exit 0 | repeat-summary.json |
| 三项指定变异 | 均 exit 1、killed/restored | mutation-summary.json |

- [x] 本轮产品改动：`capture-service.ts`、`capture-shot-service.ts`、`capture-shot-window.ts`、`capture-window.ts`；驱动只改 `capture-p2e-seed.mjs`。禁止路径 diff 空。
- [x] 未 commit/push/reset/stash/clean/checkout，未安装依赖或使用 npx。
- [x] 红/绿/变异日志完整；托盘/菜单核对结论见 17.1。
- [x] 日志在 r7，进程 cwd 在临时目录；全量日志只看结尾/报错，30 轮只看汇总。
- [x] 无任何上屏、真实截图、模拟输入、真实 AI/key、同步或 WebDAV；没有打开/复制正式库/开发库。
- [x] 不能用假窗口单测代替下一轮 Windows 实机；R6RB1 实机项见第 9 节第 3 项。

### 17.4 r7 工作区清单

`git status --short` 相对 r6 新增跟踪修改 `main/src/capture-service.ts`，以及未跟踪 `main/test/capture-shot-shortcut.test.ts`；其余为本线此前未提交改动及只读终验报告。`git diff --stat` 跟踪文件：

```text
 app/src/capture/CaptureApp.tsx    | 48 +++++++++++++++++++++++++++++++++------
 app/src/capture/ai.ts             |  5 ++--
 app/src/capture/capture.css       |  6 +++++
 app/src/components/icons.tsx      |  1 +
 app/src/lib/ipc-transport.ts      |  5 ++++
 build/capture.mjs                 | 23 +++++++++++++++++--
 build/esbuild.mjs                 |  1 +
 core/src/capture/ai.ts            | 18 +++++++--------
 core/test/capture-ai.test.ts      | 22 ++++++++++--------
 main/src/capture-service.ts       | 14 +++++++++++-
 main/src/capture-window.ts        | 36 ++++++++++++++++++-----------
 main/src/main.ts                  |  3 ++-
 main/src/preload.ts               | 10 ++++++++
 main/test/capture-topmost.test.ts |  4 +++-
 vite.config.ts                    |  1 +
 15 files changed, 149 insertions(+), 48 deletions(-)
```

## 18. 返工 r8

依据终验报告「复验7·代码」R7I1、R7I2，以及 R7.8 的上屏步骤。本轮只改多屏 refocus 和主窗唤起守卫。提醒的弹出、通知点击、卡片动作都保持原代码。证据在 `D:\CCSwitch\claude\agent-tmp\p2e\r8\`，进程 cwd 为其 `cwd`，npm 均以 `--prefix` 指向本副本。未启动产品、Electron、驱动、helper、watchdog，未上屏、截图或模拟键鼠。第 9 节已写入 R7.8 的可执行命令、PATH、cwd、UTF-8 日志写法和预计时长；那些命令本轮没有执行。

### 18.1 问题编号 → 修改 → 测试

| 项目 | 修改与证据边界 | 对应测试 |
| --- | --- | --- |
| **R7I1 多屏焦点** | `refocusSelectors` 不再逐个 `focus`。已有框选窗拿着焦点则一次都不调。否则只 `focus` 一次：鼠标所在屏上存活、可见、属于当前会话的框选窗。该扇不可用则退回会话开始时记下的初始焦点窗。都没有则什么都不做，也不抛错。按鼠标屏选窗只有 `pickSelectorByMouseScreen`，初始焦点和 refocus 共用；文件里 `getDisplayNearestPoint` 只出现一次 | `main/test/capture-shot-refocus.test.ts` 五例：共用选窗、已有焦点、鼠标在 A、A 已销毁退回、全都不可用 |
| **R7I2 唤起入口** | 守卫只在 `interceptMainRaise`，读同一个 `isSelecting()`。`showMainWindow`、托盘单击、托盘双击、无主窗时的 `activate` 都走它。托盘「显示主窗口」「看没回应的提醒」、`second-instance`、Ctrl+Alt+N 经 `showMainWindow` / `handleQuickAdd` / `handleOpenUnanswered`。为真时不 show、不 focus 主窗，只 `refocusSelectors()`。读取阶段 phase=reading，`isSelecting()` 为假，原行为恢复。快速添加只有 `CommandOrControl+Alt+N` 这一处注册。打包态 `Menu.setApplicationMenu(null)`，没有应用菜单模板 | `main/test/capture-shot-raise.test.ts`：上述每个入口各一例；会话中主窗 show/focus 未调用且 refocus 被调用；会话结束后恢复 |
| **托盘双击** | 产品原先没有 `double-click` 监听。新增后，非截图时该监听不做开合，避免和单击叠成两次开关。截图中若系统发出 double-click，同样只 refocus | `托盘双击：会话中只 refocus，结束后不额外开合` |
| **退出** | 托盘「退出」仍调用 `quit()`，不进守卫。退出走 `before-quit`，截图会话一并取消 | `托盘「退出」在会话中照常执行` |
| **提醒卡（只核对，不改）** | 早上汇总、到点、错过的自动弹出走 `showInactive()`，这条路径不调用 `BrowserWindow.focus`。自动弹卡用 `showInactive`，不主动拿焦点；它和框选窗在 Windows 上都是 topmost，谁盖住谁没有实测，待验。r8 用层级名称推断卡片在下面，该推断不成立。点系统通知的 `bringToFront()` 会 `show` 并 `focus` 卡片。卡片「打开」走 `focusItem`，「我的一天」走 `openMyDay`，两者都调用未守卫的 `presentMainWindow`，会把主窗 show/focus 到前面。这三处保持原行为，列入第 9 节第 13、14 项 | 静态源码断言：`showInactive()`、`pop-up-menu`、`screen-saver`、`showMainWindow: presentMainWindow`。`reminder-service.ts`、`reminder-scheduler.ts`、`reminder-window.ts` 本轮无改动 |

### 18.2 先红后绿及指定变异（本轮 Node/Vitest 实测）

- `red-renderer.log`：实现前。raise 因 `main-raise.ts` 尚不存在而收集失败；refocus 4 失败 / 1 通过。当时仍绿的是「A 已销毁退回」——旧的逐窗 `focus` 也会碰到那一扇。
- `green-renderer.log`：行为落地后 3 文件 25 通过（含既有 shortcut）。
- `recheck-renderer.log`：补上框选行的 `displayId` 类型、去掉测试里的 `this` 别名之后，同样 3 文件 25 通过。

| 变异 | 实测结果与日志 |
| --- | --- |
| 恢复成遍历全部框选窗 `focus` | 3 失败 / 12 通过，exit 1。鼠标在 A、A 已销毁退回、全都不可用变红。`mutation-R7I1-walk-all.log` |
| 去掉「已有焦点不动」 | 1 失败 / 14 通过，exit 1。已有焦点一例变红。`mutation-R7I1-no-keep-focus.log` |
| 去掉 `showMainWindow` 的守卫 | 5 失败 / 10 通过，exit 1。showMainWindow、显示主窗口、看没回应、second-instance、Ctrl+Alt+N 变红。单击、双击、退出、activate 仍走各自的 `interceptMainRaise`，保持绿。`mutation-R7I2-no-show-guard.log` |
| 去掉 `second-instance` 的守卫 | 1 失败 / 14 通过，exit 1。仅 second-instance 变红。`mutation-R7I2-no-second-instance-guard.log` |

每个变异精确命中一次，finally 从原字节恢复并核 SHA256；`mutation-summary.json` 四项 killed 与 restored 均为 true。假窗口、无真实桌面。新测试连跑 30 次：`repeat-summary.json` 为 30/30，均 exit 0。每轮只跑 refocus 与 raise 两个文件。

### 18.3 门槛与标准自检

| 门槛 | r8 最终结果 | 日志 |
| --- | --- | --- |
| `npm run typecheck` | exit 0 | typecheck.log |
| `npm test` | exit 0；core 1164/1164、renderer/main 1338/1338（84 文件）。相对 r7 的 1323，新增 15 项、2 个文件 | test.log |
| `npm run lint` | exit 0；0 错误、64 警告（≤65） | lint.log |
| `npm run docs:check` | exit 0；断链 0 | docs-check.log |
| `git diff --check` | exit 0 | diff-check.log |
| 新测试连跑 30 次 | 30/30，均 exit 0 | repeat-summary.json |
| 四项指定变异 | 均 exit 1，killed/restored | mutation-summary.json |

- [x] 本轮产品改动：`main-raise.ts`（新）、`capture-shot-window.ts`、`capture-shot-service.ts`、`capture-window.ts`、`main.ts`、`tray.ts`。测试为 `capture-shot-refocus.test.ts`、`capture-shot-raise.test.ts`，以及 shortcut 源码断言改为共用选窗。禁止路径（`rpc.ts`、`core/src/remote/`、`core/src/ai/`、`parse.ts`）diff 为空。提醒三个源文件无改动。
- [x] 未 commit、push、reset、stash、clean、checkout，未安装依赖，未使用 npx。
- [x] 红/绿/变异/30 连跑日志都在 r8。全量日志只看结尾。
- [x] 无上屏、真实截图、模拟输入、真实 AI 或 key、同步或 WebDAV。没有打开或复制正式库和开发库。
- [x] 假窗口不能代替这台机器的多屏前台，也不能代替提醒卡是否盖住框选窗。实机项见第 9 节第 3、9、12、13 项。

### 18.4 待设计方定（本轮不改代码）

1. 点系统通知后 `bringToFront()` 会 `show` 并 `focus` 提醒卡，框选进行中会抢走键盘焦点。
2. 卡片「打开」和「我的一天」仍走 `presentMainWindow`，框选进行中会 show 并 focus 主窗。
3. 自动弹卡用 `showInactive`，不主动拿焦点；它和框选窗在 Windows 上都是 topmost，谁盖住谁没有实测，待验。不用层级名称推断遮挡。

### 18.5 r8 工作区清单

`git status --short` 相对 r7 结束时，跟踪文件新增 `main/src/tray.ts` 的修改；未跟踪新增 `main/src/main-raise.ts`、`main/test/capture-shot-refocus.test.ts`、`main/test/capture-shot-raise.test.ts`。其余仍是本线此前未提交改动。当前 `git diff --stat`（只含已跟踪文件）：

```text
 app/src/capture/CaptureApp.tsx    | 48 +++++++++++++++++++++++++++++++------
 app/src/capture/ai.ts             |  5 ++--
 app/src/capture/capture.css       |  6 +++++
 app/src/components/icons.tsx      |  1 +
 app/src/lib/ipc-transport.ts      |  5 ++++
 build/capture.mjs                 | 23 ++++++++++++++++--
 build/esbuild.mjs                 |  1 +
 core/src/capture/ai.ts            | 18 +++++++-------
 core/test/capture-ai.test.ts      | 22 +++++++++--------
 main/src/capture-service.ts       | 14 ++++++++++-
 main/src/capture-window.ts        | 39 ++++++++++++++++++++----------
 main/src/main.ts                  | 50 +++++++++++++++++++++------------------
 main/src/preload.ts               | 10 ++++++++
 main/src/tray.ts                  |  7 ++++++
 main/test/capture-topmost.test.ts |  4 +++-
 vite.config.ts                    |  1 +
 16 files changed, 184 insertions(+), 70 deletions(-)
```

## 19. 返工 r9

依据终验报告「复验8·代码」R8I1、R8I2、R8N1，以及遗留 R6I2。延迟显示在执行那一刻复查截图状态。提醒服务、调度、窗口三个源文件不改。证据在 `D:\CCSwitch\claude\agent-tmp\p2e\r9\`，进程 cwd 为其 `cwd`。未启动产品、Electron、驱动、helper、watchdog，未上屏、截图或模拟键鼠。第 9 节的上屏命令改为 `Out-File -Encoding utf8`，本轮没有执行那些命令。

### 19.1 问题编号 → 修改 → 测试

| 项目 | 修改与证据边界 | 对应测试 |
| --- | --- | --- |
| **R8I1 未答延迟定位** | `handleOpenUnanswered` 在 `did-finish-load` 里再调同一个 `interceptMainRaise`。框选中只 `refocusSelectors`，不 `focusItem`，也不清未答标记。不排队，会话结束后不自动补弹。发起时尚未框选、窗口已加载完的同步路径仍立刻定位并清标记 | `E-r9-R8I1 未答提醒在加载完成时才发现框选` |
| **R8I1 首次显示** | `installWindowReveal` 的 `ready-to-show` 在真正 `show` 前再查一次。框选中直接返回：不 maximize、不 show，`pending` 和 `revealed` 保持。下次正常 `show` 仍补上欠下的最大化。隐藏启动仍是 ready-to-show 什么都不做 | `E-r9-R8I1 首次显示执行时才进入框选`；既有 `window-restore.test.ts` 五例仍过 |
| **不改提醒共用函数** | `reminder-scheduler.ts` 的 `focusItem` 和 `main.ts` 的 `presentMainWindow` 没有截图守卫。提醒弹卡、点通知、卡片「打开」和「我的一天」保持原行为 | `提醒共用的 focusItem 和 presentMainWindow 不加截图守卫` |
| **R8N1 可见性** | 产品里 `selectorUsable` 本来就要求 `isVisible()`。补两例：鼠标屏那扇存活但隐藏，则 focus 可见的初始窗；鼠标屏没有框选窗且初始窗隐藏，则一次 focus 都不调 | `E-r9-R8N1` 两例。删掉 `isVisible` 后这两例变红 |
| **R8I2 层级** | 交付说明不再用 `pop-up-menu` / `screen-saver` 推断谁盖住谁。改为：自动弹卡用 `showInactive`，不主动拿焦点；它和框选窗在 Windows 上都是 topmost，谁盖住谁没有实测，待验 | 第 9 节第 13 项，第 18 节相应句子已改 |
| **R6I2 日志编码** | 上屏命令改为控制台 UTF-8 解码，再 `2>&1 \| Out-File -Encoding utf8`。不用 PowerShell 5.1 的 `*>` 文件重定向 | 探针 `encoding-probe.log` 文件头 `EF BB BF`，不是 `FF FE`，中文逐字读回。上屏命令本身未执行 |
| **已知限制** | 截图中提醒弹卡和卡片动作的 Z 序和焦点，作为已知限制观察，不阻断 | 第 9 节第 14 项。提醒三个源文件无 diff |

### 19.2 先红后绿及指定变异（本轮 Node/Vitest 实测）

- `red-renderer.log`：实现前 2 失败 / 8 通过。未答回调得到 `show/focus/focus-item`；首次显示得到 `maximize/show`。R8N1 两例在实现前已通过，因为可见性检查原本就在。
- `green-renderer.log`：延迟、refocus、raise、window-restore 共 4 文件 25 通过。

| 变异 | 实测结果与日志 |
| --- | --- |
| 去掉未答延迟定位的执行时复查 | 1 失败 / 9 通过，exit 1。回调仍 `show/focus/focus-item`。`mutation-R8I1-no-recheck-place.log` |
| 去掉首次显示的执行时复查 | 1 失败 / 9 通过，exit 1。ready-to-show 仍 show。`mutation-R8I1-no-recheck-reveal.log` |
| 框选中挡下时仍清未答标记 | 1 失败 / 9 通过，exit 1。refocus 已发生且没有 show，但标记被清空。`mutation-R8I1-clear-when-blocked.log` |
| 删掉 `isVisible` | 2 失败 / 8 通过，exit 1。两例 R8N1 变红。`mutation-R8N1-no-visible.log` |

每个变异精确命中一次，finally 从原字节恢复并核 SHA256；`mutation-summary.json` 四项 killed 与 restored 均为 true。假窗口、无真实桌面。新测试连跑 30 次：`repeat-summary.json` 为 30/30，均 exit 0。每轮跑 delay 与 refocus 两个文件。

### 19.3 门槛与标准自检

| 门槛 | r9 最终结果 | 日志 |
| --- | --- | --- |
| `npm run typecheck` | exit 0 | typecheck.log |
| `npm test` | exit 0；core 1164/1164、renderer/main 1343/1343（85 文件）。相对 r8 的 1338，新增 5 项、1 个文件 | test.log |
| `npm run lint` | exit 0；0 错误、64 警告（≤65） | lint.log |
| `npm run docs:check` | exit 0；断链 0 | docs-check.log |
| `git diff --check` | exit 0 | diff-check.log |
| 新测试连跑 30 次 | 30/30，均 exit 0 | repeat-summary.json |
| 四项指定变异 | 均 exit 1，killed/restored | mutation-summary.json |

- [x] 本轮产品改动：`main-raise.ts`、`window-restore.ts`。测试为 `capture-shot-raise-delay.test.ts`、`capture-shot-refocus.test.ts` 的两例可见性，以及 raise 测试标题不再写「置顶低于框选窗」。提醒三个源文件、`rpc.ts`、`core/src/remote/`、`core/src/ai/`、`parse.ts` 无 diff。
- [x] 未 commit、push、reset、stash、clean、checkout，未安装依赖，未使用 npx。
- [x] 红/绿/变异/30 连跑日志都在 r9。全量日志只看结尾。
- [x] 无上屏、真实截图、模拟输入、真实 AI 或 key、同步或 WebDAV。没有打开或复制正式库和开发库。
- [x] 假窗口不能代替 Windows 前台。提醒卡和框选窗谁盖住谁没有实测。见第 9 节第 13、14 项。

### 19.4 r9 工作区清单

跟踪文件相对 r8 结束时新增 `main/src/window-restore.ts`。未跟踪新增 `main/test/capture-shot-raise-delay.test.ts`。`main-raise.ts` 与两份既有测试仍是未跟踪文件上的续改。当前 `git diff --stat`（只含已跟踪文件）：

```text
 app/src/capture/CaptureApp.tsx    | 48 +++++++++++++++++++++++++++++++------
 app/src/capture/ai.ts             |  5 ++--
 app/src/capture/capture.css       |  6 +++++
 app/src/components/icons.tsx      |  1 +
 app/src/lib/ipc-transport.ts      |  5 ++++
 build/capture.mjs                 | 23 ++++++++++++++++--
 build/esbuild.mjs                 |  1 +
 core/src/capture/ai.ts            | 18 +++++++-------
 core/test/capture-ai.test.ts      | 22 +++++++++--------
 main/src/capture-service.ts       | 14 ++++++++++-
 main/src/capture-window.ts        | 39 ++++++++++++++++++++----------
 main/src/main.ts                  | 50 +++++++++++++++++++++------------------
 main/src/preload.ts               | 10 ++++++++
 main/src/tray.ts                  |  7 ++++++
 main/src/window-restore.ts        |  3 +++
 main/test/capture-topmost.test.ts |  4 +++-
 vite.config.ts                    |  1 +
 17 files changed, 187 insertions(+), 70 deletions(-)
```

## 20. 返工 r10

依据终验报告「复验9·代码」R9I1、R9I2。不在截图时，未答标记的清除时机和范围改回与 HEAD 相同。提醒服务、调度、窗口三个源文件不改。证据在 `D:\CCSwitch\claude\agent-tmp\p2e\r10\`，进程 cwd 为其 `cwd`。未启动产品、Electron、驱动、helper、watchdog，未上屏、截图或模拟键鼠。上屏 `.ps1` 只做 ScriptBlock 解析，没有执行。

第 19 节里「框选中挡下就不清未答标记」只在点下去的当时已经在截图时成立。点的时候不在截图、加载完成时才进入截图：标记在点击时已经按 HEAD 清掉，回调只跳过定位并 `refocusSelectors`，不把标记补回去。

### 20.1 问题编号 → 修改 → 测试

| 项目 | 修改与证据边界 | 对应测试 |
| --- | --- | --- |
| **R9I1 不在截图** | `handleOpenUnanswered` 在 `showMainWindow` 成功后，若主窗仍在加载，先注册 `did-finish-load`，随即 `clearUnanswered`。回调里只定位。已加载完则先定位再清当时的标记。加载期间新出现的标记留着；完成事件一直不来，返回时标记也已经清掉。调用顺序与复验 9 的 HEAD 探针一致：`show/focus → once:did-finish-load → clear`，之后才 `show/focus/app:focus-item` | `E-r10-R9I1 不在截图` 四例（加载时机、新增标记、未完成、已加载） |
| **R9I1 点的时候就在截图** | 仍走 r9：`showMainWindow` 返回 false，不清标记、不显示主窗，只 `refocusSelectors` | `E-r10-R9I1 点的时候就在截图` |
| **R9I1 点完才开始截图** | 点击时不在截图，标记已经清掉。加载完成时若已在截图，不 `focusItem`，只 refocus，不恢复标记，会话结束后不补弹 | `E-r10-R9I1 点完才开始截图` |
| **R9I2 模板编码** | 三份上屏 `.ps1` 改为 UTF-8 带 BOM。不用「按扩展名找唯一 exe」。PS 5.1 的 `Get-Command` ScriptBlock 解析出的 `$exe` 与 `release\win-unpacked\` 下唯一 exe 的路径逐字相同 | `template-encoding.json`：两份 `equalToDisk=true`，`invoked=false`。`helper-compile-r7.ps1` 没有 exe 字面量，BOM 与解析错误 0 |
| **已知限制** | 截图中提醒弹卡和卡片动作的 Z 序和焦点，作为已知限制观察，不阻断 | 第 9 节第 14 项。提醒三个源文件无 diff |

### 20.2 先红后绿及指定变异（本轮 Node/Vitest 实测）

- `red-renderer.log`：实现前 4 失败 / 4 通过。失败的是加载中清标记时机、加载中新增标记、完成事件未到、点完才开始截图。点的时候已在截图、已加载的同步路径、首次显示和共用函数锁在实现前已通过。
- `green-renderer.log`：delay 与 raise 共 2 文件 18 通过。

| 变异 | 实测结果与日志 |
| --- | --- |
| 把清标记挪回加载完成以后 | 4 失败 / 4 通过，exit 1。返回时还没有 clear，新增标记被清掉。`mutation-R9I1-clear-after-load.log` |
| 点的时候就在截图仍清标记 | 1 失败 / 7 通过，exit 1。没有 show，但调用里出现 clear。`mutation-R9I1-clear-while-selecting.log` |

每个变异精确命中一次，finally 从原字节恢复并核 SHA256；`mutation-summary.json` 两项 killed 与 restored 均为 true，SHA256 `dc6b176a53689887a06ce8f19cb4b3818822cd5e99cda87aa012c4ee0beeae82`。假窗口、无真实桌面。新测试连跑 30 次：`repeat-summary.json` 为 30/30，均 exit 0。每轮只跑 `capture-shot-raise-delay.test.ts`。

### 20.3 门槛与标准自检

| 门槛 | r10 最终结果 | 日志 |
| --- | --- | --- |
| `npm run typecheck` | exit 0 | typecheck.log |
| `npm test` | exit 0；core 1164/1164、renderer/main 1348/1348（85 文件）。相对 r9 的 1343，新增 5 项 | test.log |
| `npm run lint` | exit 0；0 错误、64 警告（≤65） | lint.log |
| `npm run docs:check` | exit 0；断链 0 | docs-check.log |
| `git diff --check` | exit 0 | diff-check.log |
| 新测试连跑 30 次 | 30/30，均 exit 0 | repeat-summary.json |
| 两项指定变异 | 均 exit 1，killed/restored | mutation-summary.json |

- [x] 本轮产品改动：`main/src/main-raise.ts` 的 `handleOpenUnanswered`。测试为 `main/test/capture-shot-raise-delay.test.ts`。两份都仍是未跟踪文件上的续改。副本外三份上屏 `.ps1` 只加了 UTF-8 BOM。提醒三个源文件、`rpc.ts`、`core/src/remote/`、`core/src/ai/`、`parse.ts` 无 diff。
- [x] 未 commit、push、reset、stash、clean、checkout，未安装依赖，未使用 npx。
- [x] 红/绿/变异/30 连跑日志都在 r10。全量日志只看结尾。
- [x] 无上屏、真实截图、模拟输入、真实 AI 或 key、同步或 WebDAV。没有打开或复制正式库和开发库。
- [x] 假窗口不能代替 Windows 前台。模板解析不能代替下一轮上屏。见第 9 节。

### 20.4 r10 工作区清单

r10 没有改已跟踪文件。`git diff --stat` 仍是 r9 结束时的 17 个已跟踪文件、187 行新增、70 行删除。未跟踪续改：`main/src/main-raise.ts`、`main/test/capture-shot-raise-delay.test.ts`、本交付说明。上屏模板在副本外的 `agent-tmp\p2e\recheck7\next-r7-template\`。


## 21. 返工 r11

依据终验报告「复验10·实机」R10RI1、R10RI2、R10RI3，以及设计方本轮拍板。实机来源是 `concentrated-real/evidence-1791188872356/` 和 `recheck10-real-1791188836050/`，只读JSON/日志；未重跑实机。继续现有未提交改动，没有回退r1～r10。本轮证据在 `D:\CCSwitch\claude\agent-tmp\p2e\r11\`，启动cwd为其 `cwd`；PATH先加两项Node目录，npm始终以 `--prefix D:\CCSwitch\claude\site-windows-todo-p2c` 调用。Node测试与纯函数导入不会启动驱动入口。

### 21.1 问题编号 → 修改 → 证据

| 问题 | 修改 | 回归证据 |
| --- | --- | --- |
| **R10RI1末尾证据** | 页面在原有focusSeq归还焦点、setSelectionRange之后记录真实 `selectionStart/selectionEnd/valueLength/activeElementIsInput`。preload只有GCJL_SHOT_DEBUG=1才暴露窄桥，main也仅调试时监听；复用capture-shot stage输出 `input-focus`。登记owner/主框架/精确URL与四字段类型校验后输出，无原话。非调试时不创建记录、不读取选择端点、不发送调试IPC。原焦点恢复行为未改 | DOM五例先移走焦点、把光标放中间，再触发框选取消、读回完成、读取失败、读取Esc取消和原生焦点归还；每条记录三数字等于末尾且activeElementIsInput=true。另测非调试零记录、真实preload开关、恶意字段与非主框架拒绝。DOM已在末尾，没有新增产品光标修复 |
| **R10RI1驱动判定** | 驱动保留完整stage元数据，按本次操作mark之后最近的input-focus记录判末尾：三个非负整数相等且焦点为true。UIA TextPattern只留参考；缺记录为需判读，坏记录为不通过 | 纯函数覆盖UIA假阴性、缺selectionStart、中间光标、失焦与缺证据；实机是否收到记录仍待下轮 |
| **R10RI2草稿流程** | 不改产品自动规则草稿。读回步骤变为UIA核对草稿→Esc返回修改→UIA核对原话。helper只新增草稿标题/保存控件计数，兼容多条折叠标题按钮；原话严格等于seed原话加换行和OCR文字，textRequests必须为空。核对失败立即停本轮，绝不按Enter保存 | 纯函数核对步骤序列没有Enter、草稿控件存在、精确原话、AI文本请求为空；正负判定均覆盖 |
| **R10RI2隔离库** | seed记录事项数；产品/助手确认退出后、删除隔离目录前，以openDb(readonly:true)统计本轮已有隔离库，记录cleanup.itemCount。统计失败或数目变化使驱动失败；postcheck还要求itemCountUnchanged=true。不迁移、不建库、不读正式/开发库 | 四例seed真实临时库只读统计为0；纯函数拒绝新增/缺失统计；实际postcheck脚本的内存fixture证明新增事项不能判收尾通过 |
| **R10RI3进程JSON** | 两模板共用powerShellRows/parsePowerShellRows/processSnapshotPids：对象→单元素数组，数组保留，空/null→空数组。postcheck同时规范化历史快照和新查询。supervise记录查询/解析错误，错误不能判清场通过。Windows ESM共享模块用file URL，实际导入已检查 | 直接执行实际postcheck源码，文件、PowerShell、写盘边界全部用内存fixture；分别喂对象/数组/空快照及对象/数组/空残留，结论为无残留通过、有残留失败。没有运行真实postcheck/驱动/supervise入口 |
| **R10RN1相邻编码** | 在同一supervise进程查询前显式设Console.OutputEncoding=UTF8，保留中文EXE精确路径。BOM脚本不改 | 静态合同与Node语法通过；中文进程元数据实机读回仍待验 |

检查其他PowerShell JSON消费处：当前build和标准next-r7-template只有上述进程查询消费数组形状；helper的stdout协议逐条输出固定对象，outer-audit/helper-compile是固定顶层对象，process-residue用InputObject数组输出且自身ForEach-Object可接单对象。历史concentrated-real证据与脚本没有修改。原postcheck中未使用的cmd字符串已移除。

### 21.2 先红后绿、变异和30连跑

- `red-renderer-final.log`：11失败/1通过（15既有用例跳过），预期缺DOM记录、窄桥、驱动判定函数。
- `red-postcheck.log`：4失败；准确复现单对象rows.map崩溃、空rows崩溃和null残留长度崩溃。`red-seed.log`：4失败/2通过，seed未记录事项数。
- `red-postcheck-itemcount.log`：1失败，新增事项仍被误判通过；`red-template-import.log`：1失败，抓住Windows裸D盘路径不能作为ESM导入。两项随即修正并保留日志。
- `green-renderer.log`：8文件57通过；`green-core-final.log`：postcheck及seed共12通过。早期green-renderer-initial.log保留了一项测试环境URL用法错误，修正测试文件路径后转绿，不计为产品缺陷。

| 指定变异 | 最终结果 | 日志 |
| --- | --- | --- |
| DOM记录不报selectionStart | 5失败/7通过，exit1 | mutation-R10RI1-no-selectionStart.log |
| 读回步骤恢复Enter | 1失败/11通过，exit1 | mutation-R10RI2-enter-after-readback.log |
| postcheck恢复无条件rows.map | 2失败/10通过，exit1 | mutation-R10RI3-unconditional-map.log |

每项精确匹配一次，先保存完整字节，在finally恢复并核SHA256；没有使用Git回退命令。`mutation-summary.json`三项killed/restored均为true。变异只在无窗口测试期间临时实施。恢复后新增测试及seed相关验证连跑30次：每轮renderer12、core12，全部exit0，见`repeat-summary.json`与60份repeat日志；最终源码与恢复哈希相符。

### 21.3 门槛、差异审查和交接

| 门槛 | r11结果 | 日志 |
| --- | --- | --- |
| typecheck | exit0，架构边界和四组tsc通过 | typecheck.log |
| test | exit0，core1170/1170，renderer/main1360/1360（87文件） | test.log |
| lint | exit0，0错误、64警告≤65 | lint.log |
| docs:check | exit0，断链0 | docs-check.log |
| git diff --check | exit0 | diff-check.log |
| 静态语法 | 5份Node脚本检查exit0，helper只解析、0错误、invoked=false | syntax.json |
| 30连跑/三项变异 | 30/30通过；3/3变异变红且恢复 | repeat-summary.json、mutation-summary.json |

本轮续改13个既有文件，新增3个测试文件；副本外续改标准postcheck-r7.mjs和supervise-once-r7.mjs。具体清单与SHA256见`final-integrity.json`，增量差异见`final-r11.diff`。capture-shot-window.ts仅新增调试监听；r7～r10会话状态、选窗、快捷键、主窗入口及延迟唤起守卫正文不改。main.ts/main-raise.ts/tray.ts/window-restore.ts/capture-service.ts/capture-shot-service.ts/capture-window.ts，以及禁止路径与提醒三个源文件均与本轮开始SHA相同；终验报告只读。审查未发现重复产品逻辑、隐藏成功兜底、数据库/AI/同步/权限行为变更。

全程没有桌面窗口、产品/Electron/驱动/helper/watchdog入口、真屏读取、键鼠模拟、真实AI/key、同步或WebDAV；没有打开或复制正式/开发库。未commit/push/reset/stash/clean/checkout，未装依赖或用npx。先前未提交文件、分支与HEAD保留。第9节待验清单和上屏步骤已更新；**下一步是独立代码复验，再由设计方安排集中实机验证，不能把本轮DOM/纯fixture通过写成实机通过**。

## 22. 返工 r12

依据终验报告「复验11·实机」R11RI1、R11RN1，以及设计方本轮拍板。r11 把「textRequests 必须为空」写成草稿通过条件，和 seed 开启 fast 后产品 800ms 自动识别冲突。本轮只改驱动和它的测试，不改产品、不回退 r1～r11。证据在 `D:\CCSwitch\claude\agent-tmp\p2e\r12\`，进程 cwd 为其 `cwd`；PATH 先加两项 Node 目录，npm 始终以 `--prefix D:\CCSwitch\claude\site-windows-todo-p2c` 调用。未启动产品、Electron、驱动、helper、watchdog，未上屏、截图或模拟键鼠。

### 22.1 问题编号 → 修改 → 测试

| 问题 | 修改 | 回归证据 |
| --- | --- | --- |
| **R11RI1 草稿** | `ruleDraftVerdict` 不再要求 `textRequests` 为空。仍要求草稿标题数大于 0、保存按钮恰好 1 个、原话严格等于 seed 原话加换行加 OCR 文字，且 `readOnly===false`。每一条请求的 `url` 必须与本轮 `R.seed.urls[0]` 同为 `http://127.0.0.1:<端口>`。假服务按到达的 Host 记下这个地址；有一条打到别处就判不通过 | 2 条打到 `http://127.0.0.1:2224/chat/completions` 仍通过。一条打到 `https://api.openai.com` 不通过；服务地址本身不是回环也不通过。标题为 0、保存按钮为 0 或 2、`found=false`、原话不精确、不可编辑，仍然不通过 |
| **R11RI1 原话保留** | 「不保存退出后原话保留」去掉 `R.text.length===0`。`originalRetainedVerdict` 只要求找到输入框、原话等于预期、`shotCenter` 非空。文字请求条数不参与。Esc 前后驱动不按 Enter、不写库。没有保存仍只在收尾用 `itemCountVerdict` 比对事项数，这一处不改 | 传入 2 条文字请求仍判保留。`shotCenter` 为 null 或空数组、原话不精确、`found=false` 不通过。驱动源码不再出现 `R.text.length` |
| **R11RN1 证据覆盖** | `applyGuardError`：同名项已有记录时只追加 `error`，`verdict`、`domFocus`、`uia`、`ocr`、`stages` 都留着。没有旧记录时仍写「未测」加 `error`。guard 的 catch 改调它，并照旧写日志和 `results.json` | 先写入带 `domFocus` 和 `uia` 的通过项，再触发异常处理。原字段还在，并多出 `error` |

### 22.2 先红后绿、变异和 30 连跑

- `red-r12.log`：3 失败 / 4 跳过。两条打到本机假服务的请求被判 false；驱动仍含 `R.text.length`；异常处理尚未改为只追加 `error`。
- `green-r12.log`：`capture-shot-readback.test.ts` 7 通过，含 r11 原有 4 例。

| 指定变异 | 最终结果 | 日志 |
| --- | --- | --- |
| 恢复「textRequests 必须为空」 | 1 失败 / 2 通过，exit 1。两条本机请求被判 false | `mutation-R11RI1-require-empty.log` |
| 去掉回环地址校验 | 1 失败 / 2 通过，exit 1。非回环请求被判 true | `mutation-R11RI1-no-loopback.log` |
| 恢复异常处理的整项覆盖 | 1 失败 / 2 通过，exit 1。`domFocus` 和 `uia` 被盖掉 | `mutation-R11RN1-overwrite.log` |

每项精确命中一次，finally 从原字节恢复并核 SHA256，没有使用 Git 回退。三项 SHA256 都是 `a4cb679db54caaee31bea7077e39c34c584a3f8f107f81df17746ea27099c7a7`，`mutation-summary.json` 的 killed 与 restored 都为 true。新测试连跑 30 次：`repeat-summary.json` 为 30/30，均 exit 0。每轮只跑 `-t E-r12`。

### 22.3 门槛与交接

| 门槛 | r12 结果 | 日志 |
| --- | --- | --- |
| typecheck | exit 0 | typecheck.log |
| test | exit 0；core 1170/1170，renderer/main 1363/1363（87 文件）。相对 r11 的 1360，新增 3 项 | test.log |
| lint | exit 0；0 错误、64 警告（≤65） | lint.log |
| docs:check | exit 0；断链 0 | docs-check.log |
| git diff --check | exit 0 | diff-check.log |
| 30 连跑 / 三项变异 | 30/30 通过；3/3 变红且恢复 | repeat-summary.json、mutation-summary.json |

本轮只改 `build/capture-p2e-control.mjs`、`build/capture-p2e-drive.mjs`、`main/test/capture-shot-readback.test.ts`，以及本说明第 9 节第 3 步和第 4 项的判定依据。产品代码、数据库、同步协议和 r7～r11 守卫没有改。未 commit、push、reset、stash、clean、checkout，未装依赖，未用 npx。没有打开或复制正式库、开发库，没有连接同步、WebDAV 或真实 AI。

**下一步仍是独立复验，再由设计方安排实机。本轮纯函数通过不能写成实机通过。** Esc 返回修改后的原话保留，以及读取中取消，都还要下一轮实机。

## 23. 合并 codex/p2 后的测试例句调整

合并提交 `61dd061` 之后，全量测试有 2 条失败。失败原因是 `7b6f981` 已把全角数字和「周五截止」纳入规则，这两条的前提（规则没认出来，于是采用合法 AI 值并标黄）不再成立。这不是产品缺陷。本轮只改测试和本节，没有改产品代码。

规则入口是 `core/src/capture/parse.ts` 的 `parseCapture`。仓库里没有 `core/src/parse.ts`。上下文与随手记测试时钟相同：`today=2026-10-04`，`now=10:00`，`side=work`。

| 旧例句 | 规则输出 |
| --- | --- |
| `２０２６-１０-０８以前整理材料记录，１５：３０联系监理` | 安排日 `2026-10-04`，截止日空，提醒 `{date:2026-10-04,time:15:30}`，无记录业务日期。安排日和提醒的原因都是「没说哪天，先按今天」。时间白名单仍认为这句有截止和提醒依据。 |
| `周五截止交资料` | 安排日空，截止日 `2026-10-09`，提醒空。原因是「本周这天已经过了，先按下周」。 |

`2026-10-04` 是星期日，本周五已经过去，按下周五 `2026-10-09`。这和既有「周五」推算一致，没有明显不合理。

全角这句的钟点 `15:30` 是对的。完整 ISO 日期仍不在规则语法里，所以 `2026-10-08以前` 没有变成截止日。提醒日期因此落到今天，原因写成「没说哪天」。原文里有明确日期，这个提醒日期和原文不符。这是 ISO 未入语法带出来的结果，不是新的算错。本次不改产品。

两条测试各换了一句。都用 `parseCapture` 核对过：要测的截止或提醒在规则里是空的；时间白名单仍放行，不会被「无依据丢弃」拦住。断言结构不变。

- C22 改为 `2026-10-08以前整理材料记录，零点联系监理`。AI 截止为 `2026-10-08`，提醒为 `{date:2026-10-08,time:00:00}`，业务日期仍默认今天 `2026-10-04`，`dateUnsure` 仍无。句中「零点」后面直接接「联系」，规则不把它当钟点；白名单因「联系」仍算有提醒依据。
- E-r1-I2 改为 `2026-10-09截止交资料`，仍是日期在前的「截止」。AI 截止仍是 `2026-10-09`，标黄断言不变。

另加两条小测试，只锁规则路径上的日期，不断言标黄或原因：

- `C22 旧全角例句现在走规则路径`
- `E-r1-I2 旧例句周五截止现在走规则路径`

日志在 `D:\CCSwitch\claude\agent-tmp\p2-merge-e\fix\`。改前只重跑了这两条，确认是红的；没有在改例句之前再跑一整遍全量。

| 门槛 | 结果 | 日志 |
| --- | --- | --- |
| 改前这两条 | 2 失败，exit 1 | `red-two.log` |
| 改后这 4 条 | 4 通过，exit 0 | `green-four.log` |
| 这 4 条连跑 30 次 | 30/30，每轮 4 通过 | `repeat-summary.log`，`repeat-1.log`～`repeat-30.log` |
| `typecheck` | exit 0 | `typecheck.log` |
| `test` | exit 0；node 2337/2337，vitest 1480/1480（96 文件） | `test.log` |
| `lint` | exit 0；0 错误、64 警告 | `lint.log` |
| `docs:check` | exit 0；断链 0 | `docs-check.log` |
| `git diff --check` | exit 0 | `diff-check.log` |

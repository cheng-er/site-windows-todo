/* 03 · 系统形态稿：托盘 · 通知 · 首启导入
 *
 * 这三样是 Electron 壳的能力，浏览器里做不出真行为。所以这里只做两件事：
 *   1. 画出它长什么样（实施方照着抄结构和文案）
 *   2. 把行为规格写在旁边（点了会怎样、有哪些状态、哪条是红线）
 *
 * 每样都画正常态 + 一个异常态——跟原型其余部分同一个原则：
 * 只演快乐路径的稿子会骗人。
 *
 * 落地时整个文件删掉。 */

import { useEffect } from 'react'
/* 托盘示意用真的托盘图：定稿「日食光环」的深色任务栏那套（这块画布画的就是深色任务栏）。
 * 与 main/src/tray-icons.ts 同源——都是 build/resources/icon/ 里的定稿原件。 */
import trayIdle16 from '../../../build/resources/icon/png/托盘-深色任务栏-平常-16.png'
import trayIdle32 from '../../../build/resources/icon/png/托盘-深色任务栏-平常-32.png'
import trayFailed16 from '../../../build/resources/icon/png/托盘-深色任务栏-同步失败-16.png'
import trayFailed32 from '../../../build/resources/icon/png/托盘-深色任务栏-同步失败-32.png'

/** 16 与 32 两张，按屏幕倍率取——与真托盘的多倍率图同一个做法。 */
function TrayGlyph({ x1, x2 }: { x1: string; x2: string }) {
  return <img src={x1} srcSet={`${x1} 1x, ${x2} 2x`} width={16} height={16} alt="" style={{ display: 'block' }} />
}

function Spec({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="shape-spec">
      <div className="shape-spec-title">{title}</div>
      <ul>{children}</ul>
    </div>
  )
}

export function SystemShapes({ onClose }: { onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div className="shapes" role="dialog" aria-label="系统形态稿">
      <div className="shapes-head">
        <div>
          <h1>03 · 系统形态稿</h1>
          <div className="sub">
            托盘 · 通知 · 首启导入。<b>只是形态与规格，不是能跑的功能</b>——真行为要等 Electron 壳。
          </div>
        </div>
        <button className="btn" onClick={onClose}>关闭 ✕</button>
      </div>

      <div className="shapes-scroll">

        {/* ══════════ 1 · 托盘 ══════════ */}
        <section className="shape-block">
          <h2>一 · 托盘</h2>

          <div className="shape-row">
            <div className="shape-canvas taskbar">
              <div className="tray-icons">
                <span className="tray-ico">▲</span>
                <span className="tray-ico">🌐</span>
                <span className="tray-ico app" title="工程记录"><TrayGlyph x1={trayIdle16} x2={trayIdle32} /></span>
                <span className="tray-clock num">15:24<br />2026/8/22</span>
              </div>

              <div className="tray-menu">
                <button className="tm-item strong">打开工程记录</button>
                <div className="tm-sep" />
                <div className="tm-status">
                  今天 <b className="num">3</b> 条 · 已逾期 <b className="num overdue">1</b> 条
                </div>
                <button className="tm-item">快速添加待办…</button>
                <div className="tm-sep" />
                <button className="tm-item">
                  立即同步<span className="tm-hint">最近 03:12 成功</span>
                </button>
                <button className="tm-item">
                  远程访问<span className="tm-hint">已关闭</span>
                </button>
                <div className="tm-sep" />
                <button className="tm-item">退出</button>
              </div>
            </div>

            <Spec title="行为规格">
              <li><b>左键单击</b>：显示／隐藏主窗口。已显示时点它 = 收起，不是重复置顶</li>
              <li><b>右键</b>：出上面这个菜单</li>
              <li><b>关闭窗口 ✕</b>：默认收进托盘不退出（设置页可改成真退出）</li>
              <li><b>「快速添加待办…」</b>：开一个只有一行输入的小窗，回车即建、Esc 关。不唤起主窗口</li>
              <li>菜单里的<b>状态行不可点</b>，只报数——今天与已逾期，逾期数为 0 时那半句不显示</li>
              <li>图标三态：<b>常态</b> ／ <b>同步中</b>（转圈角标） ／ <b>同步失败</b>（红点角标）</li>
              <li>tooltip：<code>工程记录 — 今天 3 条，已逾期 1 条</code></li>
            </Spec>
          </div>

          <div className="shape-row">
            <div className="shape-canvas taskbar alt">
              <div className="tray-icons">
                {/* 红点画在定稿的失败态图里，不再另叠 CSS 角标 */}
                <span className="tray-ico app" title="同步失败"><TrayGlyph x1={trayFailed16} x2={trayFailed32} /></span>
                <span className="tray-clock num">15:26<br />2026/8/22</span>
              </div>
              <div className="tray-menu">
                <button className="tm-item strong">打开工程记录</button>
                <div className="tm-sep" />
                <div className="tm-status fail">同步失败 · 已连续 3 次</div>
                <button className="tm-item">
                  重试同步<span className="tm-hint">上次 03:44 · 云盘 401</span>
                </button>
                <button className="tm-item">查看同步日志</button>
                <div className="tm-sep" />
                <button className="tm-item">退出</button>
              </div>
            </div>

            <Spec title="异常态：同步失败">
              <li>图标加<b>红点角标</b>，tooltip 变成失败原因</li>
              <li>菜单第一项从「立即同步」换成「<b>重试同步</b>」，并带上次失败的时刻与原因</li>
              <li><b>不弹通知</b>——同步失败是常态噪声（断网、云盘限流），弹窗会让人麻木。只在托盘上标</li>
              <li>连续失败 ≥ 3 次才把角标转红；1～2 次静默重试</li>
            </Spec>
          </div>
        </section>

        {/* ══════════ 2 · 通知 ══════════ */}
        <section className="shape-block">
          <h2>二 · 通知</h2>

          <div className="shape-row">
            <div className="shape-canvas desktop">
              <div className="toast-win">
                <div className="tw-app">
                  <span className="tw-ico">▦</span>工程记录
                </div>
                <div className="tw-title">补测 B 区 3 层混凝土回弹</div>
                <div className="tw-body">待办 · 今天到期 · 0/2 步骤</div>
                <div className="tw-time num">现在</div>
              </div>
            </div>

            <Spec title="行为规格">
              <li><b>没有按钮。</b>Electron 在 Windows 上的 <code>Notification</code> 不支持动作按钮；
                为此拖一个原生二进制（SnoreToast／C# helper）进打包链不划算——
                应用本来就常驻托盘，点一下就到位</li>
              <li><b>点通知本体</b>：唤起主窗口 → 切到该事项所在列表 → 选中它、右栏打开</li>
              <li>正文三段固定：<b>类型 · 到期口径 · 一个次要信息</b>（步骤进度／分类／照片数）</li>
              <li>触发后写 <code>reminder_fired</code>，<b>同一条同一时刻不重复弹</b></li>
              <li>提醒时间到但应用没开：<b>不补弹</b>，下次启动时在「今天」列表里标出来就够了。
                补弹一堆过期提醒是噪声</li>
              <li>系统「专注助手／勿扰」开着时由系统决定是否延后，我们不绕过</li>
            </Spec>
          </div>

          <div className="shape-row">
            <div className="shape-canvas desktop">
              <div className="toast-win muted">
                <div className="tw-app"><span className="tw-ico">▦</span>工程记录</div>
                <div className="tw-title">同步已恢复</div>
                <div className="tw-body">中断 2 小时 · 已补齐 4 条</div>
                <div className="tw-time num">现在</div>
              </div>
              <div className="shape-cross" aria-hidden="true" />
            </div>

            <Spec title="不做的通知（划掉的这类）">
              <li><b>同步状态类一律不弹</b>——成功、失败、恢复都不弹。它们的归属是托盘角标和设置页状态行</li>
              <li>唯一会弹通知的是<b>事项到期提醒</b>。通知的稀缺性就是它的价值</li>
              <li>批量操作完成、导出完成这类，用应用内 toast，不惊动系统</li>
            </Spec>
          </div>
        </section>

        {/* ══════════ 3 · 首启导入 ══════════ */}
        <section className="shape-block">
          <h2>三 · 首启导入</h2>

          <div className="shape-row">
            <div className="shape-canvas">
              <div className="wizard">
                <div className="wz-head">
                  <div className="wz-title">从旧版导入</div>
                  <div className="wz-sub">第一次启动才会看到这一步</div>
                </div>
                <div className="wz-callout warn">
                  开始前请确认<b>旧版电脑端没有开着</b>——同一时刻只能有一个程序写这份数据。
                </div>
                <div className="wz-path">
                  <span className="wz-path-label">旧库</span>
                  <code className="path">D:\CCSwitch\claude\site-windows\data\console.db</code>
                  <button className="btn">换一个…</button>
                </div>
                <ol className="wz-steps">
                  <li className="done"><i>✓</i>校验旧库可读<span className="wz-note num">schema 2.4</span></li>
                  <li className="done"><i>✓</i>整份备份旧库<span className="wz-note">旧库全程只读，不改动</span></li>
                  <li className="doing"><i className="spin" />导入事项与时间线<span className="wz-note num">61 / 96</span></li>
                  <li><i />建索引</li>
                  <li><i />对拍校验<span className="wz-note">条数 · 类型分布 · 照片路径</span></li>
                </ol>
                <div className="wz-bar"><span style={{ width: '52%' }} /></div>
                <div className="wz-foot">
                  <span className="wz-note">约还需 8 秒</span>
                  <button className="btn">取消</button>
                </div>
              </div>
            </div>

            <Spec title="行为规格">
              <li><b>自动探测</b>旧库位置（老版默认路径），探不到才让用户选</li>
              <li><b>旧库全程只读</b>。新库是全新文件，导入失败不影响回滚——换回老 exe 就行</li>
              <li>步骤是<b>顺序且可见</b>的，不给一根什么都不说的进度条</li>
              <li>最后一步<b>对拍校验</b>：条数、三类型分布、照片路径逐条比对。不一致就整体失败，不半途留个残库</li>
              <li>取消 = 删掉新库文件，回到"没导入过"的状态</li>
              <li>导入完成后显示摘要：<code>96 条事项 · 198 条时间线 · 58 条带照片 · 用时 21 秒</code></li>
            </Spec>
          </div>

          <div className="shape-row">
            <div className="shape-canvas">
              <div className="wizard">
                <div className="wz-head">
                  <div className="wz-title">导入失败</div>
                  <div className="wz-sub">没有写入任何数据</div>
                </div>
                <div className="wz-callout error">
                  <b>旧库正被占用。</b>检测到旧版电脑端仍在运行（<code>SiteWindows.App.exe</code>，PID 18324）。
                  请先退出它再重试——同一时刻只能有一个程序写这份数据。
                </div>
                <ol className="wz-steps">
                  <li className="done"><i>✓</i>校验旧库可读</li>
                  <li className="fail"><i>✕</i>整份备份旧库<span className="wz-note">数据库被锁定</span></li>
                </ol>
                <div className="wz-foot">
                  <button className="btn">查看详细日志</button>
                  <button className="btn primary">重试</button>
                </div>
              </div>
            </div>

            <Spec title="异常态：单写者红线被触发">
              <li>这是<b>整套系统最重要的一条红线在界面上的样子</b>：两个程序同时写一份库 = 数据分歧</li>
              <li>不只报"失败"，要<b>报出是谁占着</b>（进程名 + PID），否则用户不知道该关什么</li>
              <li><b>没有写入任何数据</b>这句要显眼——用户最怕的是"失败了但改了一半"</li>
              <li>失败必须发生在<b>备份步骤</b>或更早，导入开始后再失败就得回滚整个新库文件</li>
            </Spec>
          </div>
        </section>

        <div className="shapes-tail">
          以上三样落地时按这份规格实现；本组件与它的样式在接 Electron 壳时整体删除。
        </div>
      </div>
    </div>
  )
}

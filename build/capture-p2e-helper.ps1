# 复验2 · 阶段 B 助手（会显示桌面窗口，只在设计方安排的集中实机验证时段由 build/capture-p2e-drive.mjs 启动）。
# 一行一条 JSON 命令（stdin），一行一条 JSON 结果（stdout）。不保存任何屏幕图像：真屏只在内存里与自绘网格逐像素比对，只回传计数。
# 真实输入用 Win32 SendInput；读界面状态用 UI Automation（只看产品进程的元素）。不用任何调试协议。
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing, UIAutomationClient, UIAutomationTypes
Add-Type -ReferencedAssemblies System.Windows.Forms, System.Drawing -TypeDefinition @'
using System; using System.Text; using System.Collections.Generic; using System.Drawing; using System.Drawing.Imaging;
using System.Runtime.InteropServices; using System.Threading; using System.Windows.Forms;
public class GridForm : Form {
  public GridForm() { FormBorderStyle = FormBorderStyle.None; StartPosition = FormStartPosition.Manual; ShowInTaskbar = false; TopMost = true; }
  protected override bool ShowWithoutActivation { get { return true; } }
  protected override CreateParams CreateParams { get { CreateParams cp = base.CreateParams; cp.ExStyle |= 0x08000000 | 0x00000080 | 0x00000008; return cp; } }
}
public static class B {
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr v);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] static extern bool ShowWindowAsync(IntPtr h, int cmd);
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT p);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint flags);
  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder text, int length);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder text, int length);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint command);
  // 只在已限定产品PID的枚举内读静态窗口标题；不回传标题或任何输入正文。
  static string ProductRole(IntPtr h, string cls) {
    if(cls=="SoPY_Status")return "ime-sogou";
    StringBuilder text=new StringBuilder(128);GetWindowText(h,text,text.Capacity);
    switch(text.ToString()) { case "提醒":return "reminder";case "随手记":return "capture";case "框选截图":return "selector";case "闪记":return "main";default:return "unknown"; }
  }
  public static List<object> WindowDetails(uint pid) {
    List<object> list = new List<object>();
    EnumWindows(delegate(IntPtr h,IntPtr l) {
      uint ownerPid=PidOf(h);StringBuilder cls=new StringBuilder(256);GetClassName(h,cls,256);
      if((ownerPid==pid || cls.ToString()=="SoPY_Status") && IsWindowVisible(h) && !IsIconic(h)) {
        RECT r; GetWindowRect(h,out r);
        list.Add(new { handle=h.ToInt64(), pid=ownerPid, className=cls.ToString(), productRole=ownerPid==pid?ProductRole(h,cls.ToString()):"ime-sogou", owner=GetWindow(h,4).ToInt64(), rect=new int[]{r.L,r.T,r.R-r.L,r.B-r.T} });
      }
      return true;
    },IntPtr.Zero); return list;
  }
  public struct RECT { public int L, T, R, B; }
  public struct POINT { public int X, Y; public POINT(int x, int y) { X = x; Y = y; } }
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc p, IntPtr l);
  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx, dy; public uint mouseData, dwFlags, time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk, wScan; public uint dwFlags, time; public IntPtr extra; }
  [StructLayout(LayoutKind.Explicit)] struct UNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public UNION u; }
  public static void Dpi() { SetProcessDpiAwarenessContext(new IntPtr(-4)); }
  public static uint PidOf(IntPtr h) { uint p; GetWindowThreadProcessId(h, out p); return p; }
  public static uint ForegroundPid() { return PidOf(GetForegroundWindow()); }
  public static uint PidAt(int x, int y) { return PidOf(GetAncestor(WindowFromPoint(new POINT(x, y)), 2)); }
  public static long ForegroundWindow() { return GetAncestor(GetForegroundWindow(),2).ToInt64(); }
  public static long WindowAt(int x,int y) { return GetAncestor(WindowFromPoint(new POINT(x,y)),2).ToInt64(); }
  public static object WindowDetail(long handle,uint pid) {
    IntPtr h=new IntPtr(handle);uint ownerPid=PidOf(h);StringBuilder cls=new StringBuilder(256);GetClassName(h,cls,256);
    RECT r;GetWindowRect(h,out r);
    return new {handle=h.ToInt64(),pid=ownerPid,className=cls.ToString(),productRole=ownerPid==pid?ProductRole(h,cls.ToString()):cls.ToString()=="SoPY_Status"?"ime-sogou":"foreign",rect=new int[]{r.L,r.T,r.R-r.L,r.B-r.T}};
  }
  public static List<Rectangle> Windows(uint pid, bool minimize) {
    List<Rectangle> list = new List<Rectangle>();
    EnumWindows(delegate (IntPtr h, IntPtr l) {
      if (PidOf(h) == pid && IsWindowVisible(h)) {
        if (minimize) ShowWindowAsync(h, 6);
        else if (!IsIconic(h)) { RECT r; GetWindowRect(h, out r); list.Add(new Rectangle(r.L, r.T, r.R - r.L, r.B - r.T)); }
      }
      return true;
    }, IntPtr.Zero);
    return list;
  }
  public static void Raise(IntPtr h) { SetWindowPos(h, new IntPtr(-1), 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010); }
  // 真屏只进这个函数内的局部位图，比对完立即释放；返回 [不同, 已核对, 总数, 遮挡, 产品采样, 产品像素]。
  public static int[] Compare(Rectangle screen, Bitmap expected, List<Rectangle> products, uint appPid, uint gridPid) {
    using (Bitmap actual = new Bitmap(screen.Width, screen.Height, PixelFormat.Format32bppArgb)) {
      using (Graphics g = Graphics.FromImage(actual)) g.CopyFromScreen(screen.X, screen.Y, 0, 0, actual.Size);
      Rectangle all = new Rectangle(0, 0, screen.Width, screen.Height);
      BitmapData a = actual.LockBits(all, ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
      BitmapData e = expected.LockBits(all, ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
      try {
        int w = screen.Width, h = screen.Height, diff = 0, chk = 0, occluded = 0, productSamples = 0, productPixels = 0; int[] ra = new int[w], re = new int[w];
        for (int y = 0; y < h; y++) {
          Marshal.Copy(a.Scan0 + y * a.Stride, ra, 0, w); Marshal.Copy(e.Scan0 + y * e.Stride, re, 0, w);
          for (int x = 0; x < w; x++) {
            int sx=screen.X+x, sy=screen.Y+y;
            Rectangle product=Rectangle.Empty;
            foreach(Rectangle r in products) { if(r.Contains(sx,sy)) { product=r; break; } }
            if(!product.IsEmpty) {
              productPixels++;
              // 产品区域不作为无条件排除区：按16px网格、边缘及中心采样顶层归属。
              if((sx%16==0 && sy%16==0)||sx==product.Left||sx==product.Right-1||sy==product.Top||sy==product.Bottom-1||(sx==product.Left+product.Width/2 && sy==product.Top+product.Height/2)) {
                productSamples++; uint top=PidAt(sx,sy);
                // 透明边角必须仍是编号网格的原像素；外来窗口遮挡一律失败。
                bool gridPixel=(ra[x]&0xFFFFFF)==(re[x]&0xFFFFFF);
                if(top!=appPid && !(top==gridPid && gridPixel))occluded++;
                if(sx==product.Left+product.Width/2 && sy==product.Top+product.Height/2 && top!=appPid)occluded++;
              }
              continue;
            }
            chk++;
            if ((ra[x] & 0xFFFFFF) != (re[x] & 0xFFFFFF)) diff++;
          }
        }
        Array.Clear(ra, 0, w);
        return new int[] { diff, chk, w * h, occluded, productSamples, productPixels };
      } finally { actual.UnlockBits(a); expected.UnlockBits(e); }
    }
  }
  static bool Ext(ushort vk) { return vk == 0x2E || vk == 0x2D || (vk >= 0x21 && vk <= 0x28); }
  static INPUT Key(ushort vk, bool up) { INPUT i = new INPUT(); i.type = 1; i.u.ki.wVk = vk; i.u.ki.dwFlags = (up ? 2u : 0u) | (Ext(vk) ? 1u : 0u); return i; }
  static uint Send(INPUT[] l) { return SendInput((uint)l.Length, l, Marshal.SizeOf(typeof(INPUT))); }
  public static uint Chord(ushort[] vks) {
    uint n = 0;
    foreach (ushort v in vks) { n += Send(new INPUT[] { Key(v, false) }); Thread.Sleep(20); }
    for (int k = vks.Length - 1; k >= 0; k--) { n += Send(new INPUT[] { Key(vks[k], true) }); Thread.Sleep(20); }
    return n;
  }
  static INPUT Mouse(int x, int y, uint flags) {
    Rectangle vs = SystemInformation.VirtualScreen; INPUT i = new INPUT(); i.type = 0;
    i.u.mi.dx = (int)Math.Round((x - vs.Left) * 65535.0 / (vs.Width - 1)); i.u.mi.dy = (int)Math.Round((y - vs.Top) * 65535.0 / (vs.Height - 1));
    i.u.mi.dwFlags = flags | 0x8000 | 0x4000 | 0x0001; return i;
  }
  public static uint Click(int x, int y, bool right) {
    uint n = Send(new INPUT[] { Mouse(x, y, 0) }); Thread.Sleep(40);
    n += Send(new INPUT[] { Mouse(x, y, right ? 0x0008u : 0x0002u) }); Thread.Sleep(40);
    n += Send(new INPUT[] { Mouse(x, y, right ? 0x0010u : 0x0004u) }); return n;
  }
  public static uint Drag(int x1, int y1, int x2, int y2) {
    uint n = Send(new INPUT[] { Mouse(x1, y1, 0) }); Thread.Sleep(40);
    n += Send(new INPUT[] { Mouse(x1, y1, 0x0002) }); Thread.Sleep(40);
    for (int s = 1; s <= 12; s++) { n += Send(new INPUT[] { Mouse(x1 + (x2 - x1) * s / 12, y1 + (y2 - y1) * s / 12, 0) }); Thread.Sleep(25); }
    n += Send(new INPUT[] { Mouse(x2, y2, 0x0004) }); return n;
  }
}
'@
[B]::Dpi()
$A = [System.Windows.Automation.AutomationElement]
$stdoutW = New-Object System.IO.StreamWriter([Console]::OpenStandardOutput(), (New-Object System.Text.UTF8Encoding $false))
function Out($o) { $stdoutW.WriteLine(($o | ConvertTo-Json -Compress -Depth 5)); $stdoutW.Flush() }
$forms = @(); $pictures = @(); $screens = @([System.Windows.Forms.Screen]::AllScreens)
function Show-Grid {
  foreach ($screen in $screens) {
    $b = $screen.Bounds; $image = New-Object System.Drawing.Bitmap $b.Width, $b.Height
    $g = [System.Drawing.Graphics]::FromImage($image); $g.Clear([System.Drawing.Color]::FromArgb(46, 110, 115))
    $font = New-Object System.Drawing.Font 'Consolas', 18
    for ($y = 0; $y -lt $b.Height; $y += 100) { for ($x = 0; $x -lt $b.Width; $x += 100) {
      $g.DrawRectangle([System.Drawing.Pens]::White, $x, $y, 99, 99); $g.DrawString("$x,$y", $font, [System.Drawing.Brushes]::White, $x + 8, $y + 8) } }
    $g.FillRectangle([System.Drawing.Brushes]::Red, 0, 0, 32, 32); $g.FillRectangle([System.Drawing.Brushes]::Yellow, $b.Width - 32, $b.Height - 32, 32, 32)
    $g.FillRectangle([System.Drawing.Brushes]::Magenta, [int]($b.Width / 2), [int]($b.Height / 2), 32, 32)
    $g.Dispose(); $font.Dispose()
    $f = New-Object GridForm; $f.Bounds = $b; $f.BackgroundImage = $image; $f.BackgroundImageLayout = 'None'; $f.Show(); $f.Bounds = $b; $f.Refresh()
    $script:forms += $f; $script:pictures += $image
  }
  for ($i = 0; $i -lt 20; $i++) { [System.Windows.Forms.Application]::DoEvents(); Start-Sleep -Milliseconds 10 }
}
function Check($appPid) {
  for ($i = 0; $i -lt 10; $i++) { [System.Windows.Forms.Application]::DoEvents(); Start-Sleep -Milliseconds 10 }
  $rects = [B]::Windows([uint32]$appPid, $false)
  $diff = 0; $chk = 0; $tot = 0; $occluded = 0; $productSamples = 0; $productPixels = 0
  for ($i = 0; $i -lt $screens.Count; $i++) { $res = [B]::Compare($screens[$i].Bounds, $pictures[$i], $rects, [uint32]$appPid, [uint32]$PID); $diff += $res[0]; $chk += $res[1]; $tot += $res[2]; $occluded += $res[3]; $productSamples += $res[4]; $productPixels += $res[5] }
  $taskbarsGrid = $true
  foreach ($screen in $screens) { $b = $screen.Bounds; if ([B]::PidAt([int]($b.X + $b.Width / 2), [int]($b.Bottom - 10)) -ne [uint32]$PID) { $taskbarsGrid = $false } }
  @{ event = 'grid-check'; different = $diff; checked = $chk; total = $tot; foregroundApp = ([B]::ForegroundPid() -eq [uint32]$appPid); taskbarPointIsGrid = $taskbarsGrid; occluded = $occluded; productSamples = $productSamples; productPixels = $productPixels; windowDetails = @([B]::WindowDetails([uint32]$appPid)); appWindows = @($rects | ForEach-Object { ,@($_.X, $_.Y, $_.Width, $_.Height) }) }
}
function Find-Edit($appPid) {
  $cond = New-Object System.Windows.Automation.PropertyCondition($A::ProcessIdProperty, [int]$appPid)
  foreach ($w in $A::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children, $cond)) {
    $edit = $w.FindFirst([System.Windows.Automation.TreeScope]::Descendants, (New-Object System.Windows.Automation.PropertyCondition($A::NameProperty, '记一件事')))
    if ($edit) { return @($w, $edit) }
  }
  return $null
}
function Uia($appPid) {
  $found = $null
  for ($t = 0; $t -lt 10 -and -not $found; $t++) { $found = Find-Edit $appPid; if (-not $found) { Start-Sleep -Milliseconds 300 } }
  if (-not $found) { return @{ event = 'uia'; found = $false } }
  $w = $found[0]; $edit = $found[1]
  $named = { param($name) $w.FindFirst([System.Windows.Automation.TreeScope]::Descendants, (New-Object System.Windows.Automation.PropertyCondition($A::NameProperty, $name))) }
  $vp = $edit.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
  $caretAtEnd = $null
  try {
    $tp = $edit.GetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern); $sel = $tp.GetSelection()
    if ($sel.Length -eq 1) {
      $E = [System.Windows.Automation.Text.TextPatternRangeEndpoint]
      $caretAtEnd = ($sel[0].CompareEndpoints($E::Start, $tp.DocumentRange, $E::End) -eq 0) -and ($sel[0].CompareEndpoints($E::End, $tp.DocumentRange, $E::End) -eq 0)
    }
  } catch { $caretAtEnd = 'unsupported' }
  $shot = & $named '截图'; $send = & $named '识别'
  $draftTitleCount = 0; $draftSaveCount = 0
  foreach ($element in $w.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)) {
    if (($element.Current.ControlType -eq [System.Windows.Automation.ControlType]::Edit -and $element.Current.Name -eq '标题') -or ($element.Current.ControlType -eq [System.Windows.Automation.ControlType]::Button -and $element.Current.Name -match '^改这一条：')) { $draftTitleCount++ }
    if ($element.Current.ControlType -eq [System.Windows.Automation.ControlType]::Button -and $element.Current.Name -match '^保存( \d+ 条)?$') { $draftSaveCount++ }
  }
  $group = & $named '记到'; $sides = @(); $sideCenters = @(); $sideToggle = @()
  if ($group) { foreach ($s in $group.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)) {
    $sides += $s.Current.IsEnabled
    try { $sr = $s.Current.BoundingRectangle; $sideCenters += ,@([int]($sr.X + $sr.Width / 2), [int]($sr.Y + $sr.Height / 2)) } catch { $sideCenters += ,$null }
    try { $sideToggle += [string]$s.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern).Current.ToggleState } catch { $sideToggle += 'n/a' }
  } }
  $focused = $A::FocusedElement
  $rect = $null; if ($shot) { $r = $shot.Current.BoundingRectangle; $rect = @([int]($r.X + $r.Width / 2), [int]($r.Y + $r.Height / 2)) }
  $hint = $w.FindAll([System.Windows.Automation.TreeScope]::Descendants, (New-Object System.Windows.Automation.PropertyCondition($A::NameProperty, '取消'))).Count
  @{ event = 'uia'; found = $true; value = $vp.Current.Value; readOnly = $vp.Current.IsReadOnly; editFocused = $edit.Current.HasKeyboardFocus
     focusedName = $(if ($focused -and $focused.Current.ProcessId -eq [int]$appPid) { $focused.Current.Name } else { '(非产品)' })
     caretAtEnd = $caretAtEnd; shotCenter = $rect; shotEnabled = $(if ($shot) { $shot.Current.IsEnabled } else { $null })
     sendEnabled = $(if ($send) { $send.Current.IsEnabled } else { $null }); sidesEnabled = $sides; sideCenters = $sideCenters; sideToggle = $sideToggle; cancelHintCount = $hint; draftTitleCount = $draftTitleCount; draftSaveCount = $draftSaveCount }
}
$vk = @{ CTRL = 0x11; ALT = 0x12; SHIFT = 0x10; F9 = 0x78; ESC = 0x1B; TAB = 0x09; ENTER = 0x0D; SPACE = 0x20; D2 = 0x32 }
$reader = New-Object System.IO.StreamReader([Console]::OpenStandardInput(), (New-Object System.Text.UTF8Encoding $false))
$pending = $reader.ReadLineAsync(); $alive = $true
Out @{ event = 'helper-ready'; pid = $PID; screens = @($screens | ForEach-Object { ,@($_.Bounds.X, $_.Bounds.Y, $_.Bounds.Width, $_.Bounds.Height) }) }
try {
  while ($alive) {
    if ($forms.Count) { [System.Windows.Forms.Application]::DoEvents() }
    if ($pending.IsCompleted) {
      $line = $pending.Result; if ($null -eq $line) { break }
      $c = $line | ConvertFrom-Json
      try {
        switch ($c.op) {
          'stop' { $alive = $false; Out @{ event = 'stopping' } }
          'minimize' { [void][B]::Windows([uint32]$c.appPid, $true); Out @{ event = 'minimized'; id = $c.id } }
          'grid' { Show-Grid; Out @{ event = 'grid-ready'; id = $c.id } }
          'check' { $r = Check $c.appPid; $r.id = $c.id; Out $r }
          'uia' { $r = Uia $c.appPid; $r.id = $c.id; Out $r }
          'fg' { Out @{ foreground = [B]::WindowDetail([B]::ForegroundWindow(),[uint32]$c.appPid); windowDetails = @([B]::WindowDetails([uint32]$c.appPid)); event = 'fg'; id = $c.id; foregroundApp = ([B]::ForegroundPid() -eq [uint32]$c.appPid); windows = @([B]::Windows([uint32]$c.appPid, $false) | ForEach-Object { ,@($_.X, $_.Y, $_.Width, $_.Height) }) } }
          'point' { Out @{ target = [B]::WindowDetail([B]::WindowAt([int]$c.x,[int]$c.y),[uint32]$c.appPid); foreground = [B]::WindowDetail([B]::ForegroundWindow(),[uint32]$c.appPid); windowDetails = @([B]::WindowDetails([uint32]$c.appPid)); event = 'point'; id = $c.id } }
          'hotkey' { $n = [B]::Chord([uint16[]]@($c.keys | ForEach-Object { $vk[$_] })); Out @{ event = 'sent'; id = $c.id; inputs = $n } }
          'key' {
            if ([B]::ForegroundPid() -ne [uint32]$c.appPid -or !$c.targetHandle -or [B]::ForegroundWindow() -ne [long]$c.targetHandle) { Out @{ event = 'refused'; id = $c.id; reason = 'foreground-not-target' } }
            else { $ks = $(if ($c.keys) { @($c.keys) } else { @($c.key) }); $n = [B]::Chord([uint16[]]@($ks | ForEach-Object { $vk[$_] })); Out @{ event = 'sent'; id = $c.id; inputs = $n } } }
          'click' {
            if ([B]::PidAt([int]$c.x, [int]$c.y) -ne [uint32]$c.appPid -or !$c.targetHandle -or [B]::WindowAt([int]$c.x,[int]$c.y) -ne [long]$c.targetHandle) { Out @{ event = 'refused'; id = $c.id; reason = 'point-not-target' } }
            else { $n = [B]::Click([int]$c.x, [int]$c.y, [bool]$c.right); Out @{ event = 'sent'; id = $c.id; inputs = $n } } }
          'drag' {
            if ([B]::PidAt([int]$c.x1, [int]$c.y1) -ne [uint32]$c.appPid -or [B]::ForegroundPid() -ne [uint32]$c.appPid -or !$c.targetHandle -or [B]::WindowAt([int]$c.x1,[int]$c.y1) -ne [long]$c.targetHandle -or [B]::ForegroundWindow() -ne [long]$c.targetHandle) { Out @{ event = 'refused'; id = $c.id; reason = 'not-target' } }
            else { $n = [B]::Drag([int]$c.x1, [int]$c.y1, [int]$c.x2, [int]$c.y2); Out @{ event = 'sent'; id = $c.id; inputs = $n } } }
          'blur' {
            # 自建一个可激活的小色块窗（合成内容），真实点击它，让产品框选窗失去激活；随后收起。
            $b0 = $screens[0].Bounds
            $bf = New-Object System.Windows.Forms.Form; $bf.FormBorderStyle = 'None'; $bf.StartPosition = 'Manual'; $bf.ShowInTaskbar = $false
            $bf.BackColor = [System.Drawing.Color]::FromArgb(120, 40, 160); $bf.Bounds = New-Object System.Drawing.Rectangle ($b0.X + 40), ($b0.Bottom - 240), 240, 90
            $bf.Show(); [B]::Raise($bf.Handle)
            for ($i = 0; $i -lt 10; $i++) { [System.Windows.Forms.Application]::DoEvents(); Start-Sleep -Milliseconds 10 }
            $cx = $b0.X + 160; $cy = $b0.Bottom - 195; $own = ([B]::PidAt($cx, $cy) -eq [uint32]$PID)
            $n = 0; if ($own) { $n = [B]::Click($cx, $cy, $false) }
            for ($i = 0; $i -lt 30; $i++) { [System.Windows.Forms.Application]::DoEvents(); Start-Sleep -Milliseconds 10 }
            $fgHelper = ([B]::ForegroundPid() -eq [uint32]$PID)
            $bf.Hide(); $bf.Close(); $bf.Dispose()
            for ($i = 0; $i -lt 5; $i++) { [System.Windows.Forms.Application]::DoEvents(); Start-Sleep -Milliseconds 10 }
            Out @{ event = 'blur'; id = $c.id; clicked = $own; inputs = $n; foregroundWasHelper = $fgHelper; foregroundAppAfter = ([B]::ForegroundPid() -eq [uint32]$c.appPid) } }
          'proc' {
            $p1 = Get-Process -Id ([int]$c.appPid) -ErrorAction SilentlyContinue; $cpu1 = $p1.TotalProcessorTime.TotalMilliseconds; Start-Sleep -Milliseconds 1000
            $p2 = Get-Process -Id ([int]$c.appPid) -ErrorAction SilentlyContinue
            Out @{ event = 'proc'; id = $c.id; alive = [bool]$p2; cpuMsPerSec = $(if ($p2) { [int]($p2.TotalProcessorTime.TotalMilliseconds - $cpu1) } else { $null }); responding = $(if ($p2) { $p2.Responding } else { $null }) } }
          'selftest' { Out @{ event = 'selftest'; id = $c.id; text = '记一件事'; typeB = [bool]('B' -as [type]); methods = @([B].GetMethods() | Where-Object { $_.IsStatic } | ForEach-Object Name) } }
          default { Out @{ event = 'unknown'; id = $c.id } }
        }
      } catch { Out @{ event = 'error'; id = $c.id; op = $c.op; message = $_.Exception.Message } }
      if ($alive) { $pending = $reader.ReadLineAsync() }
    }
    Start-Sleep -Milliseconds 10
  }
} finally {
  foreach ($f in $forms) { $f.Close(); $f.Dispose() }; foreach ($i in $pictures) { $i.Dispose() }
}

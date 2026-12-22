# Runs the preview installer, clicks through the pages and captures the window (PrintWindow).
param([string]$Exe, [string]$Out, [string]$Shots = 'welcome,install,finish')
Add-Type -AssemblyName System.Drawing
Add-Type @'
using System; using System.Runtime.InteropServices; using System.Text;
public class W {
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr dc, uint f);
  [DllImport("user32.dll")] public static extern IntPtr GetDlgItem(IntPtr h, int id);
  [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr a, int x, int y, int cx, int cy, uint f);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
}
'@
function Snap($h, $name) {
  $r = New-Object W+RECT; [void][W]::GetWindowRect($h, [ref]$r)
  $w = $r.R - $r.L; $hh = $r.B - $r.T
  $bmp = New-Object System.Drawing.Bitmap $w, $hh
  $g = [System.Drawing.Graphics]::FromImage($bmp); $dc = $g.GetHdc()
  [void][W]::PrintWindow($h, $dc, 2); $g.ReleaseHdc($dc); $g.Dispose()
  $bmp.Save((Join-Path $Out "$name.png"), [System.Drawing.Imaging.ImageFormat]::Png); $bmp.Dispose()
}
New-Item -ItemType Directory -Force $Out | Out-Null
$p = Start-Process $Exe -PassThru
$h = [IntPtr]::Zero
for ($i = 0; $i -lt 60 -and $h -eq [IntPtr]::Zero; $i++) { Start-Sleep -Milliseconds 250; $p.Refresh(); $h = $p.MainWindowHandle }
if ($h -eq [IntPtr]::Zero) { throw 'installer window did not appear' }
Start-Sleep -Milliseconds 900
Snap $h 'welcome'
[void][W]::SetForegroundWindow($h)
Start-Sleep -Milliseconds 400
$rr = New-Object W+RECT; [void][W]::GetWindowRect($h, [ref]$rr)
$sb = New-Object System.Drawing.Bitmap ($rr.R - $rr.L), ($rr.B - $rr.T)
$sg = [System.Drawing.Graphics]::FromImage($sb); $sg.CopyFromScreen($rr.L, $rr.T, 0, 0, $sb.Size); $sg.Dispose()
$sb.Save((Join-Path $Out 'welcome-screen.png'), [System.Drawing.Imaging.ImageFormat]::Png); $sb.Dispose()
$next = [W]::GetDlgItem($h, 1)
[void][W]::SendMessage($next, 0x00F5, [IntPtr]::Zero, [IntPtr]::Zero)   # BM_CLICK
Start-Sleep -Milliseconds 2500
Snap $h 'install'
[void][W]::SetForegroundWindow($h)
Start-Sleep -Milliseconds 300
$r3 = New-Object W+RECT; [void][W]::GetWindowRect($h, [ref]$r3)
$b3 = New-Object System.Drawing.Bitmap ($r3.R - $r3.L), ($r3.B - $r3.T)
$g3 = [System.Drawing.Graphics]::FromImage($b3); $g3.CopyFromScreen($r3.L, $r3.T, 0, 0, $b3.Size); $g3.Dispose()
$b3.Save((Join-Path $Out 'install-screen.png'), [System.Drawing.Imaging.ImageFormat]::Png); $b3.Dispose()
Start-Sleep -Milliseconds 6200
Snap $h 'finish'
$next = [W]::GetDlgItem($h, 1)
[void][W]::PostMessage($next, 0x00F5, [IntPtr]::Zero, [IntPtr]::Zero)
Start-Sleep -Milliseconds 1500
if ($p.HasExited) { Write-Output 'installer exited after finish click' } else {
  Snap $h 'final'
  # PrintWindow draws text controls differently from the screen, so the real picture comes from CopyFromScreen.
  [void][W]::SetForegroundWindow($h)
  Start-Sleep -Milliseconds 500
  $r2 = New-Object W+RECT; [void][W]::GetWindowRect($h, [ref]$r2)
  $b2 = New-Object System.Drawing.Bitmap ($r2.R - $r2.L), ($r2.B - $r2.T)
  $g2 = [System.Drawing.Graphics]::FromImage($b2); $g2.CopyFromScreen($r2.L, $r2.T, 0, 0, $b2.Size); $g2.Dispose()
  $b2.Save((Join-Path $Out 'final-screen.png'), [System.Drawing.Imaging.ImageFormat]::Png); $b2.Dispose()
}
if (-not $p.HasExited) { $p.Kill() }
Write-Output 'ok'

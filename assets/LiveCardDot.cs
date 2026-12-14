// LiveCardDot — paint a coloured status dot on the DSH taskbar button.
//
// Derived from dsh-taskbar-dot (MIT, https://github.com/mzd1478935-art/dsh-taskbar-dot)
// TaskbarDot.cs: window discovery + ITaskbarList3::SetOverlayIcon. Rewritten here to take
// a colour on stdin so the dot can follow the live-card state palette.
//
// Protocol (managed mode): one command per line on stdin —
//   color=RRGGBB   draw a dot of that colour
//   clear          remove the overlay
// EOF clears the dot and exits.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

internal static class LiveCardDot
{
    private static string Title = "DeepSeek Harness";
    private static string OwnerPath = "";
    private static uint PreferredPid;
    private static int Diameter = 8;
    // 是否强制“进程必须是 DSH”（沙箱/受限权限下读不到进程信息，最后一档按标题认）。
    private static bool RequireProcess = true;

    [ComImport, Guid("56FDF344-FD6D-11d0-958A-006097C9A090")]
    private class TaskbarList { }

    [ComImport, Guid("EA1AFB91-9E28-4B86-90E9-9E9F8A5EEFAF"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface ITaskbarList3
    {
        void HrInit();
        void AddTab(IntPtr hwnd);
        void DeleteTab(IntPtr hwnd);
        void ActivateTab(IntPtr hwnd);
        void SetActiveAlt(IntPtr hwnd);
        void MarkFullscreenWindow(IntPtr hwnd, [MarshalAs(UnmanagedType.Bool)] bool fullscreen);
        void SetProgressValue(IntPtr hwnd, ulong completed, ulong total);
        void SetProgressState(IntPtr hwnd, int flags);
        void RegisterTab(IntPtr hwndTab, IntPtr hwndMdi);
        void UnregisterTab(IntPtr hwndTab);
        void SetTabOrder(IntPtr hwndTab, IntPtr insertBefore);
        void SetTabActive(IntPtr hwndTab, IntPtr insertBefore, uint reserved);
        void ThumbBarAddButtons(IntPtr hwnd, uint count, IntPtr buttons);
        void ThumbBarUpdateButtons(IntPtr hwnd, uint count, IntPtr buttons);
        void ThumbBarSetImageList(IntPtr hwnd, IntPtr imageList);
        [PreserveSig]
        int SetOverlayIcon(IntPtr hwnd, IntPtr icon, [MarshalAs(UnmanagedType.LPWStr)] string description);
        void SetThumbnailTooltip(IntPtr hwnd, [MarshalAs(UnmanagedType.LPWStr)] string tip);
        void SetThumbnailClip(IntPtr hwnd, IntPtr clip);
    }

    [DllImport("user32.dll")] private static extern bool EnumWindows(EnumProc cb, IntPtr p);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowTextW(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr h, out RECT r);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] private static extern IntPtr GetWindow(IntPtr h, uint command);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr h, out uint processId);
    [DllImport("user32.dll")] private static extern bool DestroyIcon(IntPtr icon);
    [DllImport("ole32.dll")] private static extern int CoCreateInstance(ref Guid clsid, IntPtr outer, uint ctx, ref Guid iid, out IntPtr instance);
    private delegate bool EnumProc(IntPtr h, IntPtr p);
    [StructLayout(LayoutKind.Sequential)] private struct RECT { public int L, T, R, B; }

    private const uint GW_OWNER = 4;

    private static readonly bool LogEnabled =
        Environment.GetEnvironmentVariable("DSH_LIVE_CARD_LOG") == "1";

    private static string LogPath()
    {
        return Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "DSH", "live-card", "dot.log");
    }

    private static void Log(string message)
    {
        if (!LogEnabled) return;
        try
        {
            string path = LogPath();
            Directory.CreateDirectory(Path.GetDirectoryName(path));
            var info = new FileInfo(path);
            if (info.Exists && info.Length > 256 * 1024) info.Delete();
            File.AppendAllText(path, DateTime.Now.ToString("s") + " " + message + Environment.NewLine);
        }
        catch { }
    }

    // 单实例接管：每个实例把 PID 写进 owner 文件，运行中定期检查；
    // 发现不是自己（有新实例接管）就退出，避免两个实例互相清点。
    private static string OwnerFile()
    {
        return Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "DSH", "live-card", "dot-owner.txt");
    }

    private static void ClaimOwnership()
    {
        try
        {
            string path = OwnerFile();
            Directory.CreateDirectory(Path.GetDirectoryName(path));
            File.WriteAllText(path, Process.GetCurrentProcess().Id.ToString());
        }
        catch { }
    }

    private static void WatchOwnership(int myPid)
    {
        var t = new Thread(() =>
        {
            while (true)
            {
                Thread.Sleep(500);
                try
                {
                    int pid;
                    string value = File.ReadAllText(OwnerFile()).Trim();
                    if (int.TryParse(value, out pid) && pid != myPid) Environment.Exit(0);
                }
                catch { }
            }
        });
        t.IsBackground = true;
        t.Start();
    }

    private static bool IsDshProcess(uint pid)
    {
        try
        {
            using (var process = Process.GetProcessById((int)pid))
            {
                // 两段式：给了 owner 路径就精确比 exe；比不到（或取模块抛权限异常）再退回进程名。
                if (OwnerPath.Length > 0)
                {
                    try
                    {
                        var module = process.MainModule;
                        if (module != null && string.Equals(module.FileName, OwnerPath, StringComparison.OrdinalIgnoreCase))
                            return true;
                    }
                    catch (System.ComponentModel.Win32Exception) { /* 拿不到模块，继续按进程名判 */ }
                    catch (InvalidOperationException) { /* 进程已退出 */ }
                }
                return string.Equals(process.ProcessName, "DeepSeek Harness", StringComparison.OrdinalIgnoreCase);
            }
        }
        catch (ArgumentException) { return false; }
        catch (InvalidOperationException) { return false; }
        catch (System.ComponentModel.Win32Exception) { return false; }
        catch (UnauthorizedAccessException) { return false; }
    }

    private static int SeenWindows;
    private static int TitleHits;
    private static int ProcHits;

    private static IntPtr FindDshWindow(out uint pid, string titleFilter)
    {
        IntPtr best = IntPtr.Zero;
        uint bestPid = 0;
        long bestArea = -1;
        var owners = new Dictionary<uint, bool>();
        SeenWindows = 0;
        TitleHits = 0;
        ProcHits = 0;
        EnumWindows((h, p) =>
        {
            if (!IsWindowVisible(h) || GetWindow(h, GW_OWNER) != IntPtr.Zero) return true;
            SeenWindows++;
            var sb = new StringBuilder(512);
            GetWindowTextW(h, sb, 512);
            if (titleFilter != null && sb.ToString().IndexOf(titleFilter, StringComparison.OrdinalIgnoreCase) < 0) return true;
            // 排除启动脚本的黑色控制台窗口（标题如 "DeepSeek Harness.bat"），否则点会画到它头上。
            string t = sb.ToString();
            if (t.EndsWith(".bat", StringComparison.OrdinalIgnoreCase) ||
                t.EndsWith(".cmd", StringComparison.OrdinalIgnoreCase) ||
                t.EndsWith(".exe", StringComparison.OrdinalIgnoreCase) ||
                t.IndexOf("cmd.exe", StringComparison.OrdinalIgnoreCase) >= 0) return true;
            TitleHits++;
            uint windowPid;
            if (GetWindowThreadProcessId(h, out windowPid) == 0) return true;
            bool matches;
            if (!owners.TryGetValue(windowPid, out matches))
            {
                matches = IsDshProcess(windowPid);
                owners[windowPid] = matches;
            }
            if (RequireProcess && !matches) return true;
            ProcHits++;
            RECT r;
            if (!GetWindowRect(h, out r)) return true;
            long area = Math.Max(0, r.R - r.L) * (long)Math.Max(0, r.B - r.T);
            bool preferred = windowPid == PreferredPid;
            bool bestPreferred = bestPid != 0 && bestPid == PreferredPid;
            if ((preferred && !bestPreferred) || (preferred == bestPreferred && area > bestArea))
            {
                bestArea = area;
                bestPid = windowPid;
                best = h;
            }
            return true;
        }, IntPtr.Zero);
        pid = bestPid;
        return best;
    }

    private static IntPtr DotIcon(Color color)
    {
        using (var bmp = new Bitmap(24, 24))
        {
            using (var g = Graphics.FromImage(bmp))
            {
                g.Clear(Color.Transparent);
                g.SmoothingMode = SmoothingMode.AntiAlias;
                using (var brush = new SolidBrush(color))
                {
                    float offset = (24f - Diameter) / 2f;
                    g.FillEllipse(brush, offset, offset, Diameter, Diameter);
                }
            }
            return bmp.GetHicon();
        }
    }

    private static ITaskbarList3 CreateTaskbar()
    {
        Guid clsid = new Guid("56FDF344-FD6D-11d0-958A-006097C9A090");
        Guid iid = new Guid("EA1AFB91-9E28-4B86-90E9-9E9F8A5EEFAF");
        IntPtr pointer;
        int hr = CoCreateInstance(ref clsid, IntPtr.Zero, 1, ref iid, out pointer);
        if (hr != 0) throw new Exception("CoCreateInstance 0x" + hr.ToString("X8"));
        var taskbar = (ITaskbarList3)Marshal.GetObjectForIUnknown(pointer);
        Marshal.Release(pointer);
        taskbar.HrInit();
        return taskbar;
    }

    private static bool Apply(ITaskbarList3 taskbar, IntPtr hwnd, Color? color, out int hr)
    {
        IntPtr icon = color.HasValue ? DotIcon(color.Value) : IntPtr.Zero;
        try
        {
            hr = taskbar.SetOverlayIcon(hwnd, icon, color.HasValue ? "Session status" : "");
            return hr == 0;
        }
        finally
        {
            if (icon != IntPtr.Zero) DestroyIcon(icon);
        }
    }

    private static Color? ParseColor(string hex)
    {
        if (string.IsNullOrWhiteSpace(hex)) return null;
        string s = hex.Trim().TrimStart('#');
        if (s.Length != 6) return null;
        int r, g, b;
        if (!int.TryParse(s.Substring(0, 2), System.Globalization.NumberStyles.HexNumber, null, out r)) return null;
        if (!int.TryParse(s.Substring(2, 2), System.Globalization.NumberStyles.HexNumber, null, out g)) return null;
        if (!int.TryParse(s.Substring(4, 2), System.Globalization.NumberStyles.HexNumber, null, out b)) return null;
        return Color.FromArgb(255, r, g, b);
    }

    // 真机定位用：每次查找窗口都把结果写一行小文件（不看日志开关），定位完可删。
    private static void WriteStatus(string result, IntPtr hwnd, uint pid)
    {
        string line = DateTime.Now.ToString("s") + " result=" + result + " hwnd=" + hwnd + " pid=" + pid +
            " seen=" + SeenWindows + " title=" + TitleHits + " proc=" + ProcHits +
            " titleCfg=" + Title + " owner=" + OwnerPath + " preferred=" + PreferredPid +
            " apply=" + LastApply + Environment.NewLine;
        try
        {
            string dir = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "DSH", "live-card");
            Directory.CreateDirectory(dir);
            File.WriteAllText(Path.Combine(dir, "dot-status.txt"), line);
        }
        catch
        {
            // 写不进 %LOCALAPPDATA% 时退到程序目录（沙箱里也能留证据）。
            try { File.WriteAllText(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "dot-status.txt"), line); }
            catch { }
        }
    }

    private static int TestHoldSeconds;
    private static string TestColor;
    private static string LastApply = "";

    [STAThread]
    private static int Main(string[] args)
    {
        foreach (string arg in args)
        {
            if (arg.StartsWith("title=", StringComparison.OrdinalIgnoreCase)) Title = arg.Substring(6);
            else if (arg.StartsWith("owner=", StringComparison.OrdinalIgnoreCase)) OwnerPath = arg.Substring(6);
            else if (arg.StartsWith("preferredpid=", StringComparison.OrdinalIgnoreCase))
                uint.TryParse(arg.Substring(13), out PreferredPid);
            else if (arg.StartsWith("size=", StringComparison.OrdinalIgnoreCase))
            {
                int px;
                if (int.TryParse(arg.Substring(5), out px)) Diameter = Math.Max(4, Math.Min(16, px));
            }
            else if (arg.StartsWith("hold=", StringComparison.OrdinalIgnoreCase))
                int.TryParse(arg.Substring(5), out TestHoldSeconds);
            else if (arg.StartsWith("color=", StringComparison.OrdinalIgnoreCase))
                TestColor = arg.Substring(6);
        }

        uint pid;
        // 三档查找：① 标题 + 进程；② 任意可见窗口 + 进程；③ 标题命中即可（受限权限读不到进程时用这档）。
        IntPtr hwnd = FindDshWindow(out pid, Title);
        string how = "title+process";
        if (hwnd == IntPtr.Zero)
        {
            hwnd = FindDshWindow(out pid, null);
            how = "any+process";
        }
        if (hwnd == IntPtr.Zero)
        {
            RequireProcess = false;
            hwnd = FindDshWindow(out pid, Title);
            how = "title-only";
        }
        WriteStatus(hwnd != IntPtr.Zero ? how : "no-window", hwnd, pid);
        if (hwnd == IntPtr.Zero) { Log("no DSH window"); return 2; }

        ITaskbarList3 taskbar;
        try { taskbar = CreateTaskbar(); } catch (Exception e) { Log(e.Message); return 3; }

        // 接管：写自己的 PID，并盯着 owner 文件；有更新的实例就退出。
        ClaimOwnership();
        WatchOwnership(Process.GetCurrentProcess().Id);

        int hr;
        // 对照实验模式：hold=<秒> + color=RRGGBB，画上后等几秒自动清点退出。
        if (TestHoldSeconds > 0)
        {
            Color? c = ParseColor(TestColor);
            bool ok = Apply(taskbar, hwnd, c, out hr);
            LastApply = "hold color=" + TestColor + " ok=" + ok + " hr=" + hr;
            WriteStatus("hold", hwnd, pid);
            Thread.Sleep(TestHoldSeconds * 1000);
            Apply(taskbar, hwnd, null, out hr);
            LastApply += " cleared hr=" + hr;
            WriteStatus("hold-done", hwnd, pid);
            return ok ? 0 : 1;
        }

        var reader = new StreamReader(Console.OpenStandardInput(), Encoding.UTF8);
        try
        {
            string line;
            while ((line = reader.ReadLine()) != null)
            {
                string cmd = line.Trim();
                if (cmd.Length == 0) continue;
                if (string.Equals(cmd, "clear", StringComparison.OrdinalIgnoreCase))
                {
                    Apply(taskbar, hwnd, null, out hr);
                    continue;
                }
                const string prefix = "color=";
                if (cmd.StartsWith(prefix, StringComparison.OrdinalIgnoreCase))
                {
                    Color? color = ParseColor(cmd.Substring(prefix.Length));
                    bool ok = Apply(taskbar, hwnd, color, out hr);
                    Log("color " + cmd.Substring(prefix.Length) + " ok=" + ok + " hr=" + hr);
                }
            }
        }
        catch (IOException) { }
        finally
        {
            Apply(taskbar, hwnd, null, out hr);
            Log("shutdown clear hr=" + hr);
        }
        return 0;
    }
}

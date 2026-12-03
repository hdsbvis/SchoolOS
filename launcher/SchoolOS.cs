// SchoolOS.exe - starts the local SchoolOS server (bundled Node runtime) and opens the app window.
//   SchoolOS.exe          open the app (starts the server if it isn't running)
//   SchoolOS.exe --sync   run one background sync and exit (used by the daily scheduled task)
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

[assembly: System.Reflection.AssemblyTitle("SchoolOS")]
[assembly: System.Reflection.AssemblyProduct("SchoolOS")]
[assembly: System.Reflection.AssemblyVersion("2.0.0.0")]

static class SchoolOS
{
    const string Url = "http://127.0.0.1:4723/";

    [STAThread]
    static int Main(string[] args)
    {
        try
        {
            string exeDir = AppDomain.CurrentDomain.BaseDirectory;
            // The exe may sit next to its "SchoolOS" project folder (e.g. in the Startup folder) or inside it.
            string app = File.Exists(Path.Combine(exeDir, "SchoolOS", "server.cjs")) ? Path.Combine(exeDir, "SchoolOS") : exeDir;
            if (!File.Exists(Path.Combine(app, "server.cjs")))
                return Fail("SchoolOS could not find its project folder next to " + exeDir);

            string node = Path.Combine(app, "runtime", "node.exe");
            if (!File.Exists(node)) node = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "nodejs", "node.exe");
            if (!File.Exists(node)) node = "node";

            bool syncOnly = Array.Exists(args, a => a.Equals("--sync", StringComparison.OrdinalIgnoreCase));
            if (syncOnly)
            {
                var p = Start(node, Quote(Path.Combine(app, "server.cjs")) + " --sync-only", app);
                p.WaitForExit(15 * 60 * 1000);
                return 0;
            }

            if (!ServerUp())
            {
                Start(node, Quote(Path.Combine(app, "server.cjs")), app);
                for (int i = 0; i < 60 && !ServerUp(); i++) Thread.Sleep(250);
                if (!ServerUp()) return Fail("The SchoolOS server did not start. See sync.log in " + app);
            }

            string edge = FindEdge();
            if (edge == null) { Process.Start(Url); return 0; }
            var si = new ProcessStartInfo(edge,
                "--app=" + Url + " --window-size=1440,920 --no-first-run --user-data-dir=" + Quote(Path.Combine(app, "profile")));
            si.UseShellExecute = false;
            var before = SchoolOSWindows();
            Process.Start(si);
            MakeFullscreen(before);
            return 0;
        }
        catch (Exception e) { return Fail(e.Message); }
    }

    // ---- fullscreen: Edge ignores --start-fullscreen for app windows, so press F11 on our own window ----
    delegate bool EnumProc(IntPtr h, IntPtr l);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
    [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
    [StructLayout(LayoutKind.Sequential)] struct RECT { public int Left, Top, Right, Bottom; }

    static List<IntPtr> SchoolOSWindows()
    {
        var list = new List<IntPtr>();
        EnumWindows((h, l) =>
        {
            if (!IsWindowVisible(h)) return true;
            var t = new StringBuilder(256); GetWindowText(h, t, 256);
            var c = new StringBuilder(256); GetClassName(h, c, 256);
            if (t.ToString() == "SchoolOS" && c.ToString().StartsWith("Chrome_WidgetWin")) list.Add(h);
            return true;
        }, IntPtr.Zero);
        return list;
    }

    static void MakeFullscreen(List<IntPtr> before)
    {
        IntPtr win = IntPtr.Zero;
        for (int i = 0; i < 80 && win == IntPtr.Zero; i++)   // up to 20 s for the page to load and set its title
        {
            Thread.Sleep(250);
            foreach (var h in SchoolOSWindows()) if (!before.Contains(h)) { win = h; break; }
        }
        if (win == IntPtr.Zero) return;
        Thread.Sleep(400);
        RECT r; GetWindowRect(win, out r);
        var screen = Screen.FromHandle(win).Bounds;
        if (r.Left <= screen.Left && r.Top <= screen.Top && r.Right >= screen.Right && r.Bottom >= screen.Bottom) return; // already fullscreen
        for (int i = 0; i < 10; i++)
        {
            SetForegroundWindow(win);
            Thread.Sleep(150);
            if (GetForegroundWindow() == win)   // only ever send the key to the SchoolOS window
            {
                keybd_event(0x7A, 0, 0, UIntPtr.Zero);       // F11 down
                keybd_event(0x7A, 0, 2, UIntPtr.Zero);       // F11 up
                return;
            }
        }
    }

    static Process Start(string file, string arguments, string dir)
    {
        var si = new ProcessStartInfo(file, arguments);
        si.WorkingDirectory = dir;
        si.UseShellExecute = false;
        si.CreateNoWindow = true;
        si.WindowStyle = ProcessWindowStyle.Hidden;
        return Process.Start(si);
    }

    static bool ServerUp()
    {
        try
        {
            var req = (HttpWebRequest)WebRequest.Create(Url + "api/status");
            req.Timeout = 800;
            using (var res = (HttpWebResponse)req.GetResponse()) return res.StatusCode == HttpStatusCode.OK;
        }
        catch { return false; }
    }

    static string FindEdge()
    {
        foreach (var root in new[] { Environment.GetEnvironmentVariable("ProgramFiles(x86)"), Environment.GetEnvironmentVariable("ProgramFiles") })
        {
            if (string.IsNullOrEmpty(root)) continue;
            string f = Path.Combine(root, "Microsoft", "Edge", "Application", "msedge.exe");
            if (File.Exists(f)) return f;
        }
        return null;
    }

    static string Quote(string s) { return "\"" + s + "\""; }

    static int Fail(string msg)
    {
        MessageBox.Show(msg, "SchoolOS", MessageBoxButtons.OK, MessageBoxIcon.Warning);
        return 1;
    }
}

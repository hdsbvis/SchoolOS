// SchoolOS.exe - starts the local SchoolOS server (bundled Node runtime) and shows SchoolOS in its own window.
//   SchoolOS.exe            open the app (fullscreen; starts the server if it isn't running)
//   SchoolOS.exe --window   open the app in a normal window instead of fullscreen
//   SchoolOS.exe --sync     run one background sync and exit (used by the daily scheduled task)
// The window is a native Windows window with WebView2 inside (built into Windows 10/11), not a browser.
// F11 switches fullscreen on and off. Closing the window leaves the server running for notifications.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Management;
using System.Net;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

[assembly: System.Reflection.AssemblyTitle("SchoolOS")]
[assembly: System.Reflection.AssemblyProduct("SchoolOS")]
[assembly: System.Reflection.AssemblyVersion("1.2.0.0")]

static class SchoolOS
{
    public const string Url = "http://127.0.0.1:4723/";
    // Files that hold a student's SchoolOS data, carried over from an older copy that ran from another folder.
    static readonly string[] DataFiles = { "data.json", "records.json", "state.json", "store.json", "session.json", "api.key", "login.secret" };

    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);

    [STAThread]
    static int Main(string[] args)
    {
        try
        {
            string exeDir = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
            // The exe may sit next to its "SchoolOS" project folder or inside it.
            string app = File.Exists(Path.Combine(exeDir, "SchoolOS", "server.cjs")) ? Path.Combine(exeDir, "SchoolOS") : exeDir;
            if (!File.Exists(Path.Combine(app, "server.cjs")))
                return Fail("SchoolOS could not find its files next to " + exeDir);

            string node = Path.Combine(app, "runtime", "node.exe");
            if (!File.Exists(node)) node = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "nodejs", "node.exe");
            if (!File.Exists(node)) node = "node";

            if (Has(args, "--sync"))
            {
                var p = Start(node, Quote(Path.Combine(app, "server.cjs")) + " --sync-only", app);
                p.WaitForExit(15 * 60 * 1000);
                return 0;
            }

            // only one SchoolOS window: a second start brings the open one to the front
            bool first;
            var mutex = new Mutex(true, "SchoolOS.AppWindow", out first);
            if (!first) { FocusExisting(); return 0; }

            EnsureServer(app, node);

            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new MainForm(app, !Has(args, "--window")));
            GC.KeepAlive(mutex);
            return 0;
        }
        catch (Exception e) { return Fail(e.Message); }
    }

    // ---- the local server ----
    static void EnsureServer(string app, string node)
    {
        string status = GetStatus();
        if (status != null && !IsOurs(status, app))
        {
            // Another SchoolOS (an older copy in a different folder) is using the port: stop it and take over.
            string oldRoot = StopOtherServer(app);
            if (oldRoot != null) CopyData(oldRoot, app);
            for (int i = 0; i < 20 && GetStatus() != null; i++) Thread.Sleep(250);
            status = null;
        }
        if (status == null)
        {
            Start(node, Quote(Path.Combine(app, "server.cjs")), app);
            for (int i = 0; i < 80 && GetStatus() == null; i++) Thread.Sleep(250);
            if (GetStatus() == null) throw new Exception("The SchoolOS server did not start. See sync.log in " + app);
        }
    }

    static bool IsOurs(string status, string app)
    {
        var m = Regex.Match(status, "\"root\"\\s*:\\s*\"((?:[^\"\\\\]|\\\\.)*)\"");
        if (!m.Success) return false;   // servers older than 1.2 don't say where they run from
        string root = m.Groups[1].Value.Replace("\\\\", "\\").TrimEnd('\\');
        return string.Equals(Path.GetFullPath(root), Path.GetFullPath(app).TrimEnd('\\'), StringComparison.OrdinalIgnoreCase);
    }

    // Stops SchoolOS servers that run from another folder. Returns that folder (for carrying data over).
    static string StopOtherServer(string app)
    {
        string found = null;
        try
        {
            using (var q = new ManagementObjectSearcher("SELECT ProcessId, CommandLine, ExecutablePath FROM Win32_Process WHERE Name='node.exe'"))
                foreach (ManagementObject m in q.Get())
                {
                    string cmd = (m["CommandLine"] as string) ?? "", exe = (m["ExecutablePath"] as string) ?? "";
                    if (cmd.IndexOf("server.cjs", StringComparison.OrdinalIgnoreCase) < 0) continue;
                    string root = RootOf(exe, cmd);
                    if (root == null || string.Equals(root, app.TrimEnd('\\'), StringComparison.OrdinalIgnoreCase)) continue;
                    try { Process.GetProcessById(Convert.ToInt32(m["ProcessId"])).Kill(); found = root; } catch { }
                }
        }
        catch { }
        Thread.Sleep(500);
        return found;
    }

    // A SchoolOS server runs <root>\runtime\node.exe server.cjs, and <root>\package.json is named "schoolos".
    static string RootOf(string exe, string cmd)
    {
        var candidates = new List<string>();
        if (exe.EndsWith("\\runtime\\node.exe", StringComparison.OrdinalIgnoreCase)) candidates.Add(Path.GetDirectoryName(Path.GetDirectoryName(exe)));
        var m = Regex.Match(cmd, "\"?([A-Za-z]:\\\\[^\"]*?)\\\\server\\.cjs");
        if (m.Success) candidates.Add(m.Groups[1].Value);
        foreach (var c in candidates)
            try
            {
                string pkg = Path.Combine(c, "package.json");
                if (File.Exists(pkg) && File.ReadAllText(pkg).Contains("\"name\":\"schoolos\"")) return c.TrimEnd('\\');
            }
            catch { }
        return null;
    }

    // First start of a new install next to an older copy: bring the student's data over (the old copy keeps its own).
    static void CopyData(string from, string to)
    {
        if (File.Exists(Path.Combine(to, "data.json"))) return;
        foreach (var f in DataFiles)
            try { if (File.Exists(Path.Combine(from, f))) File.Copy(Path.Combine(from, f), Path.Combine(to, f), false); } catch { }
        foreach (var w in Directory.GetFiles(from, "wallpaper.*"))
            try { File.Copy(w, Path.Combine(to, Path.GetFileName(w)), false); } catch { }
        try
        {
            string src = Path.Combine(from, "reports");
            if (Directory.Exists(src))
                foreach (var f in Directory.GetFiles(src, "*", SearchOption.AllDirectories))
                {
                    string dst = Path.Combine(to, "reports", f.Substring(src.Length + 1));
                    Directory.CreateDirectory(Path.GetDirectoryName(dst));
                    if (!File.Exists(dst)) File.Copy(f, dst);
                }
        }
        catch { }
    }

    static string GetStatus()
    {
        try
        {
            var req = (HttpWebRequest)WebRequest.Create(Url + "api/status");
            req.Timeout = 800; req.Proxy = null;
            using (var res = (HttpWebResponse)req.GetResponse())
            using (var r = new StreamReader(res.GetResponseStream(), Encoding.UTF8))
                return res.StatusCode == HttpStatusCode.OK ? r.ReadToEnd() : null;
        }
        catch { return null; }
    }

    static void FocusExisting()
    {
        foreach (var p in Process.GetProcessesByName("SchoolOS"))
        {
            if (p.Id == Process.GetCurrentProcess().Id || p.MainWindowHandle == IntPtr.Zero) continue;
            if (IsIconic(p.MainWindowHandle)) ShowWindow(p.MainWindowHandle, 9);
            SetForegroundWindow(p.MainWindowHandle);
            return;
        }
    }

    // ---- fallback when the WebView2 runtime is missing: Edge in app mode ----
    public static bool OpenInEdge(string app)
    {
        foreach (var root in new[] { Environment.GetEnvironmentVariable("ProgramFiles(x86)"), Environment.GetEnvironmentVariable("ProgramFiles") })
        {
            if (string.IsNullOrEmpty(root)) continue;
            string f = Path.Combine(root, "Microsoft", "Edge", "Application", "msedge.exe");
            if (!File.Exists(f)) continue;
            var si = new ProcessStartInfo(f, "--app=" + Url + " --start-maximized --no-first-run --user-data-dir=" + Quote(Path.Combine(app, "profile")));
            si.UseShellExecute = false;
            Process.Start(si);
            return true;
        }
        return false;
    }

    public static Process Start(string file, string arguments, string dir)
    {
        var si = new ProcessStartInfo(file, arguments);
        si.WorkingDirectory = dir;
        si.UseShellExecute = false;
        si.CreateNoWindow = true;
        si.WindowStyle = ProcessWindowStyle.Hidden;
        return Process.Start(si);
    }

    static bool Has(string[] args, string flag) { return Array.Exists(args, a => a.Equals(flag, StringComparison.OrdinalIgnoreCase)); }
    public static string Quote(string s) { return "\"" + s + "\""; }

    public static int Fail(string msg)
    {
        MessageBox.Show(msg, "SchoolOS", MessageBoxButtons.OK, MessageBoxIcon.Warning);
        return 1;
    }
}

class MainForm : Form
{
    readonly string app;
    readonly WebView2 web = new WebView2();
    bool full;
    FormWindowState restoreState = FormWindowState.Maximized;
    Rectangle restoreBounds;

    // F11 toggles fullscreen; links to other sites open in the normal browser.
    const string PageScript =
        "addEventListener('keydown',function(e){if(e.key==='F11'){e.preventDefault();e.stopPropagation();" +
        "window.chrome.webview.postMessage('fullscreen');}},true);";

    public MainForm(string app, bool fullscreen)
    {
        this.app = app;
        Text = "SchoolOS";
        BackColor = Color.Black;
        try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }
        var wa = Screen.PrimaryScreen.WorkingArea;
        Size = new Size(Math.Min(1440, wa.Width), Math.Min(920, wa.Height));
        StartPosition = FormStartPosition.CenterScreen;
        MinimumSize = new Size(900, 600);
        web.Dock = DockStyle.Fill;
        web.DefaultBackgroundColor = Color.Black;
        Controls.Add(web);
        if (fullscreen) Shown += delegate { SetFullscreen(true); };
        else WindowState = FormWindowState.Maximized;
        Load += async delegate
        {
            try
            {
                string dataDir = Path.Combine(app, "webview");
                var env = await CoreWebView2Environment.CreateAsync(null, dataDir, null);
                await web.EnsureCoreWebView2Async(env);
            }
            catch (WebView2RuntimeNotFoundException)
            {
                // very old Windows without WebView2: fall back to an Edge app window
                if (!SchoolOS.OpenInEdge(app)) Process.Start(SchoolOS.Url);
                Close();
                return;
            }
            catch (Exception e) { SchoolOS.Fail("SchoolOS could not open its window: " + e.Message); Close(); return; }

            var core = web.CoreWebView2;
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.AreDevToolsEnabled = false;
            core.Settings.IsZoomControlEnabled = false;
            core.Settings.IsPasswordAutosaveEnabled = false;
            core.Settings.IsGeneralAutofillEnabled = false;
            await core.AddScriptToExecuteOnDocumentCreatedAsync(PageScript);
            core.WebMessageReceived += delegate (object s, CoreWebView2WebMessageReceivedEventArgs e)
            {
                if (e.TryGetWebMessageAsString() == "fullscreen") SetFullscreen(!full);
            };
            core.ContainsFullScreenElementChanged += delegate { SetFullscreen(core.ContainsFullScreenElement); };
            core.NewWindowRequested += delegate (object s, CoreWebView2NewWindowRequestedEventArgs e)
            {
                if (IsLocal(e.Uri)) return;   // our own PDFs open in a small SchoolOS viewer window
                e.Handled = true;
                OpenOutside(e.Uri);
            };
            core.NavigationStarting += delegate (object s, CoreWebView2NavigationStartingEventArgs e)
            {
                if (IsLocal(e.Uri) || e.Uri.StartsWith("about:") || e.Uri.StartsWith("data:")) return;
                e.Cancel = true;
                OpenOutside(e.Uri);
            };
            core.ProcessFailed += delegate (object s, CoreWebView2ProcessFailedEventArgs e)
            {
                if (e.ProcessFailedKind == CoreWebView2ProcessFailedKind.BrowserProcessExited) Close();
                else core.Reload();
            };
            core.Navigate(SchoolOS.Url);
        };
    }

    static bool IsLocal(string uri)
    {
        return uri.StartsWith("http://127.0.0.1:4723", StringComparison.OrdinalIgnoreCase) || uri.StartsWith("http://localhost:4723", StringComparison.OrdinalIgnoreCase);
    }

    static void OpenOutside(string uri)
    {
        if (uri.StartsWith("http://") || uri.StartsWith("https://") || uri.StartsWith("mailto:"))
            try { Process.Start(new ProcessStartInfo(uri) { UseShellExecute = true }); } catch { }
    }

    void SetFullscreen(bool on)
    {
        if (on == full) return;
        full = on;
        if (on)
        {
            restoreState = WindowState == FormWindowState.Minimized ? FormWindowState.Maximized : WindowState;
            restoreBounds = WindowState == FormWindowState.Normal ? Bounds : RestoreBounds;
            FormBorderStyle = FormBorderStyle.None;
            WindowState = FormWindowState.Normal;
            Bounds = Screen.FromControl(this).Bounds;
        }
        else
        {
            FormBorderStyle = FormBorderStyle.Sizable;
            Bounds = restoreBounds.IsEmpty ? Screen.FromControl(this).WorkingArea : restoreBounds;
            WindowState = restoreState;
        }
    }

    protected override bool ProcessCmdKey(ref Message msg, Keys keyData)
    {
        if (keyData == Keys.F11) { SetFullscreen(!full); return true; }
        return base.ProcessCmdKey(ref msg, keyData);
    }
}

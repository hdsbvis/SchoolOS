// SchoolOS.exe - starts the local SchoolOS server (bundled Node runtime) and shows SchoolOS in its own window.
//   SchoolOS.exe              open the app (fullscreen; starts the server if it isn't running)
//   SchoolOS.exe --window     open the app in a normal window instead of fullscreen
//   SchoolOS.exe --sync       run one background sync and exit (used by the daily scheduled task)
//   SchoolOS.exe schoolos:... a SchoolOS link, e.g. from a notification button:
//       schoolos:open  schoolos:sync  schoolos:mini  schoolos:tab?grades  schoolos:assignment?ID
//       schoolos:done?ID  schoolos:focus?ID
// The window is a native Windows window with WebView2 inside (built into Windows 10/11), not a browser.
// F11 switches fullscreen. Closing the window keeps SchoolOS in the tray (bottom right) for notifications.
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
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Win32;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

[assembly: System.Reflection.AssemblyTitle("SchoolOS")]
[assembly: System.Reflection.AssemblyProduct("SchoolOS")]
[assembly: System.Reflection.AssemblyVersion("1.4.0.0")]

static class SchoolOS
{
    public const string Url = "http://127.0.0.1:4723/";
    // Files that hold a student's SchoolOS data, carried over from an older copy that ran from another folder.
    static readonly string[] DataFiles = { "data.json", "records.json", "state.json", "store.json", "session.json", "absences.json", "api.key", "login.secret" };

    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindWindow(string cls, string title);
    [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr h, int msg, IntPtr w, ref COPYDATASTRUCT l);
    [StructLayout(LayoutKind.Sequential)]
    public struct COPYDATASTRUCT { public IntPtr dwData; public int cbData; public IntPtr lpData; }
    public const int WM_COPYDATA = 0x004A;
    public const string WindowTitle = "SchoolOS";
    public const string MessageWindowTitle = "SchoolOS.Messages";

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

            RegisterLinks();
            string link = Array.Find(args, a => a.StartsWith("schoolos:", StringComparison.OrdinalIgnoreCase));
            string cmd = link == null ? null : LinkToCommand(link);

            // only one SchoolOS: a second start (or a notification button) talks to the one that is open
            bool first;
            var mutex = new Mutex(true, "SchoolOS.AppWindow", out first);
            if (!first)
            {
                if (GetStatus() == null) EnsureServer(app, node);   // the window is open but its server stopped: start it again
                if (SendCommand(cmd ?? "show")) return 0;
                Thread.Sleep(1500);                       // the first one may still be starting
                SendCommand(cmd ?? "show");
                return 0;
            }

            EnsureServer(app, node);
            // buttons that only need the server: no window
            if (cmd != null && (cmd.StartsWith("done:") || cmd == "sync"))
            {
                if (cmd == "sync") Post("api/sync", "{}");
                else Post("api/done", "{\"id\":" + Json(cmd.Substring(5)) + ",\"done\":true}");
                return 0;
            }

            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new MainForm(app, !Has(args, "--window"), cmd));
            GC.KeepAlive(mutex);
            return 0;
        }
        catch (Exception e) { return Fail(e.Message); }
    }

    // schoolos:tab?grades -> "tab:grades"; schoolos:done?ID -> "done:ID"
    static string LinkToCommand(string link)
    {
        string s = link.Substring("schoolos:".Length).TrimStart('/');
        int q = s.IndexOf('?');
        string verb = (q < 0 ? s : s.Substring(0, q)).TrimEnd('/').ToLowerInvariant();
        string arg = q < 0 ? "" : Uri.UnescapeDataString(s.Substring(q + 1));
        if (!Regex.IsMatch(verb, "^[a-z]{2,20}$")) return "show";
        if (arg.Length > 200) arg = arg.Substring(0, 200);
        return arg.Length > 0 ? verb + ":" + arg : verb;
    }

    // schoolos: links (notification buttons) open this exe. Per-user, no admin needed.
    static void RegisterLinks()
    {
        try
        {
            string exe = Application.ExecutablePath;
            using (var k = Registry.CurrentUser.CreateSubKey(@"Software\Classes\schoolos"))
            {
                k.SetValue("", "URL:SchoolOS");
                k.SetValue("URL Protocol", "");
                using (var i = k.CreateSubKey("DefaultIcon")) i.SetValue("", Quote(exe) + ",0");
                using (var c = k.CreateSubKey(@"shell\open\command")) c.SetValue("", Quote(exe) + " \"%1\"");
            }
        }
        catch { }
    }

    public static bool SendCommand(string cmd)
    {
        IntPtr win = FindWindow(null, MessageWindowTitle);
        if (win == IntPtr.Zero) return false;
        byte[] bytes = Encoding.Unicode.GetBytes(cmd + "\0");
        IntPtr mem = Marshal.AllocHGlobal(bytes.Length);
        try
        {
            Marshal.Copy(bytes, 0, mem, bytes.Length);
            var cds = new COPYDATASTRUCT { dwData = new IntPtr(0x5C05), cbData = bytes.Length, lpData = mem };
            SendMessage(win, WM_COPYDATA, IntPtr.Zero, ref cds);
            return true;
        }
        finally { Marshal.FreeHGlobal(mem); }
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
        CopyDir(Path.Combine(from, "reports"), Path.Combine(to, "reports"));
        // the private Edge profile that keeps the MySchool sign-in ("Keep me signed in"), so the student needn't sign in again
        CopyDir(Path.Combine(from, "myschool-profile"), Path.Combine(to, "myschool-profile"));
        CopyDir(Path.Combine(from, "absences-profile"), Path.Combine(to, "absences-profile"));
    }

    static void CopyDir(string src, string dstRoot)
    {
        if (!Directory.Exists(src)) return;
        try
        {
            foreach (var f in Directory.GetFiles(src, "*", SearchOption.AllDirectories))
                try
                {
                    string dst = Path.Combine(dstRoot, f.Substring(src.Length + 1));
                    Directory.CreateDirectory(Path.GetDirectoryName(dst));
                    if (!File.Exists(dst)) File.Copy(f, dst);
                }
                catch { }
        }
        catch { }
    }

    public static string GetStatus()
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

    public static bool Post(string path, string json)
    {
        try
        {
            var req = (HttpWebRequest)WebRequest.Create(Url + path);
            req.Method = "POST"; req.ContentType = "application/json"; req.Timeout = 3000; req.Proxy = null;
            byte[] b = Encoding.UTF8.GetBytes(json);
            using (var s = req.GetRequestStream()) s.Write(b, 0, b.Length);
            using (var res = (HttpWebResponse)req.GetResponse()) return (int)res.StatusCode < 300;
        }
        catch { return false; }
    }

    public static string Json(string s)
    {
        var b = new StringBuilder("\"");
        foreach (char c in s)
        {
            if (c == '"' || c == '\\') b.Append('\\').Append(c);
            else if (c < 0x20 || c == (char)0x2028 || c == (char)0x2029 || c == '<') b.Append("\\u").Append(((int)c).ToString("x4"));
            else b.Append(c);
        }
        return b.Append('"').ToString();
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

// An invisible window with a fixed title that other SchoolOS.exe starts send their commands to.
class MessageWindow : NativeWindow
{
    readonly Action<string> onCommand;
    public MessageWindow(Action<string> onCommand)
    {
        this.onCommand = onCommand;
        CreateHandle(new CreateParams { Caption = SchoolOS.MessageWindowTitle });
    }
    protected override void WndProc(ref Message m)
    {
        if (m.Msg == SchoolOS.WM_COPYDATA)
        {
            var cds = (SchoolOS.COPYDATASTRUCT)Marshal.PtrToStructure(m.LParam, typeof(SchoolOS.COPYDATASTRUCT));
            if (cds.dwData == new IntPtr(0x5C05) && cds.cbData > 0 && cds.cbData < 4096)
            {
                string cmd = Marshal.PtrToStringUni(cds.lpData, cds.cbData / 2).TrimEnd('\0');
                onCommand(cmd);
            }
            m.Result = new IntPtr(1);
            return;
        }
        base.WndProc(ref m);
    }
}

class MainForm : Form
{
    readonly string app;
    readonly WebView2 web = new WebView2();
    readonly NotifyIcon tray = new NotifyIcon();
    readonly System.Windows.Forms.Timer trayTimer = new System.Windows.Forms.Timer();
    MessageWindow messages;
    MiniForm mini;
    bool full, ready, quitting;
    readonly List<string> pending = new List<string>();
    FormWindowState restoreState = FormWindowState.Maximized;
    Rectangle restoreBounds;
    static Task<CoreWebView2Environment> env;

    public static Task<CoreWebView2Environment> Env(string app)
    {
        if (env == null) env = CoreWebView2Environment.CreateAsync(null, Path.Combine(app, "webview"), null);
        return env;
    }

    // F11 toggles fullscreen; the page can ask the window for things (fullscreen, mini widget, quit).
    const string PageScript =
        "addEventListener('keydown',function(e){if(e.key==='F11'){e.preventDefault();e.stopPropagation();" +
        "window.chrome.webview.postMessage('fullscreen');}},true);" +
        "window.SchoolOSApp={native:true,send:function(c){window.chrome.webview.postMessage('cmd:'+c)}};";

    public MainForm(string app, bool fullscreen, string firstCommand)
    {
        this.app = app;
        Text = SchoolOS.WindowTitle;
        BackColor = Color.Black;
        try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }
        var wa = Screen.PrimaryScreen.WorkingArea;
        Size = new Size(Math.Min(1440, wa.Width), Math.Min(920, wa.Height));
        StartPosition = FormStartPosition.CenterScreen;
        MinimumSize = new Size(900, 600);
        web.Dock = DockStyle.Fill;
        web.DefaultBackgroundColor = Color.Black;
        Controls.Add(web);
        if (firstCommand != null && firstCommand != "show" && firstCommand != "open") pending.Add(firstCommand);
        if (fullscreen) Shown += delegate { SetFullscreen(true, Screen.PrimaryScreen); };   // at start: the main screen, not wherever the mouse is
        else WindowState = FormWindowState.Maximized;
        SetupTray();
        messages = new MessageWindow(c => BeginInvoke(new Action(() => RunCommand(c))));
        FormClosing += OnClosing;
        // a monitor plugged in or out, or the resolution changed: keep covering the whole screen
        SystemEvents.DisplaySettingsChanged += delegate { if (full && IsHandleCreated) BeginInvoke(new Action(() => Bounds = Screen.FromControl(this).Bounds)); };
        Load += async delegate
        {
            try { await web.EnsureCoreWebView2Async(await Env(app)); }
            catch (WebView2RuntimeNotFoundException)
            {
                // very old Windows without WebView2: fall back to an Edge app window
                if (!SchoolOS.OpenInEdge(app)) Process.Start(SchoolOS.Url);
                quitting = true; tray.Visible = false; Close();
                return;
            }
            catch (Exception e) { SchoolOS.Fail("SchoolOS could not open its window: " + e.Message); quitting = true; tray.Visible = false; Close(); return; }

            var core = web.CoreWebView2;
            Configure(core);
            await core.AddScriptToExecuteOnDocumentCreatedAsync(PageScript);
            core.WebMessageReceived += delegate (object s, CoreWebView2WebMessageReceivedEventArgs e)
            {
                string m = e.TryGetWebMessageAsString();
                if (m == "fullscreen") SetFullscreen(!full);
                else if (m != null && m.StartsWith("cmd:")) RunCommand(m.Substring(4));
            };
            core.ContainsFullScreenElementChanged += delegate { SetFullscreen(core.ContainsFullScreenElement); };
            core.ProcessFailed += delegate (object s, CoreWebView2ProcessFailedEventArgs e)
            {
                if (e.ProcessFailedKind == CoreWebView2ProcessFailedKind.BrowserProcessExited) { quitting = true; Close(); }
                else core.Reload();
            };
            core.NavigationCompleted += delegate
            {
                if (ready) return;
                var t = new System.Windows.Forms.Timer { Interval = 1500 };   // give the page a moment to load its data
                t.Tick += delegate { t.Stop(); t.Dispose(); ready = true; foreach (var c in pending.ToArray()) RunCommand(c); pending.Clear(); };
                t.Start();
            };
            core.Navigate(SchoolOS.Url);
        };
    }

    // shared by the main window and the mini widget
    public static void Configure(CoreWebView2 core)
    {
        core.Settings.IsStatusBarEnabled = false;
        core.Settings.AreDevToolsEnabled = false;
        core.Settings.IsZoomControlEnabled = false;
        core.Settings.IsPasswordAutosaveEnabled = false;
        core.Settings.IsGeneralAutofillEnabled = false;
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
    }

    void SetupTray()
    {
        tray.Icon = Icon ?? SystemIcons.Application;
        tray.Text = "SchoolOS";
        var menu = new ContextMenuStrip();
        menu.Items.Add("Open SchoolOS", null, delegate { RunCommand("show"); }).Font = new Font(menu.Font, FontStyle.Bold);
        menu.Items.Add("Mini widget", null, delegate { RunCommand("mini"); });
        menu.Items.Add("Sync now", null, delegate { RunCommand("sync"); });
        menu.Items.Add("Start focus (25 min)", null, delegate { RunCommand("focus"); });
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("Quit SchoolOS", null, delegate { RunCommand("quit"); });
        tray.ContextMenuStrip = menu;
        tray.DoubleClick += delegate { RunCommand("show"); };
        tray.BalloonTipClicked += delegate { RunCommand("show"); };
        tray.Visible = true;
        trayTimer.Interval = 60000;
        trayTimer.Tick += delegate { UpdateTray(); };
        trayTimer.Start();
        UpdateTray();
    }

    async void UpdateTray()
    {
        string s = await Task.Run(() => SchoolOS.GetStatus());
        if (s == null || tray == null) return;
        var t = Regex.Match(s, "\"due\":\\{\"today\":(\\d+),\"tomorrow\":(\\d+)\\}");
        string text = "SchoolOS";
        if (t.Success)
        {
            int a = int.Parse(t.Groups[1].Value), b = int.Parse(t.Groups[2].Value);
            if (a > 0) text += " · " + a + " due today";
            if (b > 0) text += " · " + b + " due tomorrow";
            if (a == 0 && b == 0) text += " · nothing due tomorrow";
        }
        if (s.Contains("\"syncing\":true")) text += " · syncing…";
        tray.Text = text.Length > 63 ? text.Substring(0, 63) : text;
    }

    public void RunCommand(string cmd)
    {
        if (string.IsNullOrEmpty(cmd)) return;
        switch (cmd)
        {
            case "show": case "open": ShowWindowNow(); return;
            case "mini": ToggleMini(); return;
            case "quit": Quit(); return;
            case "sync": Task.Run(() => SchoolOS.Post("api/sync", "{}")); tray.ShowBalloonTip(3000, "SchoolOS", "Syncing with MySchool…", ToolTipIcon.None); return;
            case "reload": if (ready) web.CoreWebView2.ExecuteScriptAsync("window.loadData&&loadData()"); if (mini != null) mini.Reload(); return;
        }
        if (cmd.StartsWith("done:"))
        {
            string id = cmd.Substring(5);
            Task.Run(() => SchoolOS.Post("api/done", "{\"id\":" + SchoolOS.Json(id) + ",\"done\":true}"))
                .ContinueWith(_ => BeginInvoke(new Action(() => RunCommand("reload"))));
            return;
        }
        ShowWindowNow();
        if (!ready) { pending.Add(cmd); return; }
        web.CoreWebView2.ExecuteScriptAsync("window.schoolosCommand&&window.schoolosCommand(" + SchoolOS.Json(cmd) + ")");
    }

    void ShowWindowNow()
    {
        if (!Visible) Show();
        if (WindowState == FormWindowState.Minimized) WindowState = full ? FormWindowState.Normal : restoreState;
        Activate();
        BringToFront();
    }

    void ToggleMini()
    {
        if (mini != null && !mini.IsDisposed) { mini.Close(); mini = null; return; }
        mini = new MiniForm(app, this);
        mini.FormClosed += delegate { mini = null; };
        mini.Show();
    }

    void OnClosing(object sender, FormClosingEventArgs e)
    {
        if (quitting || e.CloseReason != CloseReason.UserClosing) { tray.Visible = false; return; }
        // closing the window keeps SchoolOS in the tray, so notifications and the mini widget keep working
        e.Cancel = true;
        if (full) SetFullscreen(false);
        Hide();
        string hint = Path.Combine(app, "webview", "tray-hint-shown");
        if (!File.Exists(hint))
        {
            tray.ShowBalloonTip(5000, "SchoolOS is still here", "It keeps running in the tray for notifications. Right-click the icon to quit.", ToolTipIcon.None);
            try { File.WriteAllText(hint, DateTime.Now.ToString("s")); } catch { }
        }
    }

    void Quit()
    {
        quitting = true;
        trayTimer.Stop();
        tray.Visible = false;
        SchoolOS.Post("api/quit", "{}");
        if (mini != null) mini.Close();
        Close();
        Application.Exit();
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

    void SetFullscreen(bool on) { SetFullscreen(on, null); }
    void SetFullscreen(bool on, Screen target)
    {
        if (on == full) return;
        full = on;
        if (on)
        {
            restoreState = WindowState == FormWindowState.Minimized ? FormWindowState.Maximized : WindowState;
            restoreBounds = WindowState == FormWindowState.Normal ? Bounds : RestoreBounds;
            FormBorderStyle = FormBorderStyle.None;
            WindowState = FormWindowState.Normal;
            Bounds = (target ?? Screen.FromControl(this)).Bounds;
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

    protected override void Dispose(bool disposing)
    {
        if (disposing) { tray.Dispose(); trayTimer.Dispose(); if (messages != null) messages.DestroyHandle(); }
        base.Dispose(disposing);
    }
}

// A small always-on-top window with the clock, next lesson, next test and what's due (app/mini.html).
class MiniForm : Form
{
    readonly WebView2 web = new WebView2();
    readonly MainForm main;

    public MiniForm(string app, MainForm main)
    {
        this.main = main;
        Text = "SchoolOS mini";
        FormBorderStyle = FormBorderStyle.FixedToolWindow;
        ShowInTaskbar = false;
        TopMost = true;
        BackColor = Color.Black;
        StartPosition = FormStartPosition.Manual;
        var wa = Screen.PrimaryScreen.WorkingArea;
        Size = new Size(340, 470);
        Location = new Point(wa.Right - Width - 16, wa.Bottom - Height - 16);
        web.Dock = DockStyle.Fill;
        web.DefaultBackgroundColor = Color.Black;
        Controls.Add(web);
        Load += async delegate
        {
            try
            {
                await web.EnsureCoreWebView2Async(await MainForm.Env(app));
                MainForm.Configure(web.CoreWebView2);
                web.CoreWebView2.WebMessageReceived += delegate (object s, CoreWebView2WebMessageReceivedEventArgs e)
                {
                    string m = e.TryGetWebMessageAsString();
                    if (m != null && m.StartsWith("cmd:")) main.RunCommand(m.Substring(4));
                };
                web.CoreWebView2.Navigate(SchoolOS.Url + "mini.html");
            }
            catch (Exception e) { SchoolOS.Fail("The mini widget could not open: " + e.Message); Close(); }
        };
    }

    public void Reload() { if (web.CoreWebView2 != null) web.CoreWebView2.Reload(); }
}

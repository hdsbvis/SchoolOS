// SchoolOS-Setup.exe: per-user installer (no admin rights). The app files are embedded as "payload.zip".
//   SchoolOS-Setup.exe                         interactive wizard
//   SchoolOS-Setup.exe --silent [--dir PATH] [--no-startup] [--no-desktop] [--no-startmenu] [--no-task] [--no-launch]
//   SchoolOS-Setup.exe --silent --update --dir PATH   (used by the in-app updater: replaces the program files, keeps data and choices)
//   "Uninstall SchoolOS.exe" --uninstall [--silent]
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.IO.Compression;
using System.Management;
using System.Reflection;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

[assembly: AssemblyTitle("SchoolOS Setup")]
[assembly: AssemblyProduct("SchoolOS")]
[assembly: AssemblyVersion("1.4.0.0")]

static class Setup
{
    public const string Version = "1.4.0";
    public const string AppName = "SchoolOS";
    const string UninstallKey = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\SchoolOS";
    const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
    const string TaskName = "SchoolOS Daily Sync";

    public static string DefaultDir { get { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "SchoolOS"); } }

    [STAThread]
    static int Main(string[] args)
    {
        var a = new List<string>(args);
        bool silent = a.Contains("--silent");
        Application.EnableVisualStyles();
        try
        {
            if (a.Contains("--uninstall"))
            {
                string dir = Path.GetDirectoryName(Application.ExecutablePath);
                if (!silent && MessageBox.Show("Remove SchoolOS from this computer?\n\nThis also deletes its synced data, settings and the saved MySchool sign-in. Your study guides in Documents stay.",
                    "Uninstall SchoolOS", MessageBoxButtons.YesNo, MessageBoxIcon.Question) != DialogResult.Yes) return 0;
                Uninstall(dir);
                if (!silent) MessageBox.Show("SchoolOS was removed.", "SchoolOS", MessageBoxButtons.OK, MessageBoxIcon.Information);
                return 0;
            }
            if (silent)
            {
                int i = a.IndexOf("--dir");
                var o = new Options
                {
                    Dir = i >= 0 && i + 1 < a.Count ? a[i + 1] : DefaultDir,
                    Startup = !a.Contains("--no-startup"),
                    Desktop = !a.Contains("--no-desktop"),
                    StartMenu = !a.Contains("--no-startmenu"),
                    Task = !a.Contains("--no-task"),
                    Update = a.Contains("--update")
                };
                Install(o, (p, s) => Console.WriteLine("{0,3}% {1}", p, s));
                if (!a.Contains("--no-launch")) Launch(o.Dir);
                return 0;
            }
            Application.Run(new Wizard());
            return 0;
        }
        catch (Exception e)
        {
            if (silent) { Console.Error.WriteLine(e.Message); return 1; }
            MessageBox.Show(e.Message, "SchoolOS Setup", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            return 1;
        }
    }

    public class Options { public string Dir; public bool Startup, Desktop, StartMenu = true, Task, Update; }

    // ---------------- install ----------------
    public static void Install(Options o, Action<int, string> progress)
    {
        string dir = Path.GetFullPath(o.Dir);
        progress(2, "Closing SchoolOS if it is running…");
        StopRunning(dir);
        Directory.CreateDirectory(dir);

        progress(5, "Copying files…");
        using (var s = Assembly.GetExecutingAssembly().GetManifestResourceStream("payload.zip"))
        {
            if (s == null) throw new Exception("This installer is incomplete (no payload). Download it again from GitHub.");
            using (var zip = new ZipArchive(s, ZipArchiveMode.Read))
            {
                int n = 0, total = zip.Entries.Count;
                foreach (var e in zip.Entries)
                {
                    n++;
                    string target = Path.GetFullPath(Path.Combine(dir, e.FullName));
                    if (!target.StartsWith(dir, StringComparison.OrdinalIgnoreCase)) continue; // never write outside the install folder
                    if (e.FullName.EndsWith("/")) { Directory.CreateDirectory(target); continue; }
                    Directory.CreateDirectory(Path.GetDirectoryName(target));
                    e.ExtractToFile(target, true);
                    if (n % 20 == 0 || n == total) progress(5 + 80 * n / total, "Copying files… " + n + " / " + total);
                }
            }
        }
        // the uninstaller is this same program
        File.Copy(Application.ExecutablePath, Path.Combine(dir, "Uninstall SchoolOS.exe"), true);

        string exe = Path.Combine(dir, "SchoolOS.exe");
        if (!o.Update)
        {
        progress(88, "Creating shortcuts…");
        if (o.StartMenu) Shortcut(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), "SchoolOS.lnk"), exe, dir);
        if (o.Desktop) Shortcut(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "SchoolOS.lnk"), exe, dir);

        using (var run = Registry.CurrentUser.CreateSubKey(RunKey))
            if (o.Startup) run.SetValue(AppName, "\"" + exe + "\""); else run.DeleteValue(AppName, false);

        if (o.Task)
        {
            progress(92, "Scheduling the morning sync…");
            Run("schtasks.exe", "/Create /F /SC DAILY /ST 07:00 /TN \"" + TaskName + "\" /TR \"\\\"" + exe + "\\\" --sync\"");
        }
        }

        progress(96, "Registering SchoolOS with Windows…");
        using (var k = Registry.CurrentUser.CreateSubKey(UninstallKey))
        {
            k.SetValue("DisplayName", "SchoolOS");
            k.SetValue("DisplayVersion", Version);
            k.SetValue("Publisher", "SchoolOS contributors");
            k.SetValue("DisplayIcon", exe);
            k.SetValue("InstallLocation", dir);
            k.SetValue("UninstallString", "\"" + Path.Combine(dir, "Uninstall SchoolOS.exe") + "\" --uninstall");
            k.SetValue("QuietUninstallString", "\"" + Path.Combine(dir, "Uninstall SchoolOS.exe") + "\" --uninstall --silent");
            k.SetValue("URLInfoAbout", "https://github.com/hdsbvis/SchoolOS");
            k.SetValue("NoModify", 1, RegistryValueKind.DWord);
            k.SetValue("NoRepair", 1, RegistryValueKind.DWord);
            k.SetValue("EstimatedSize", (int)(DirSize(dir) / 1024), RegistryValueKind.DWord);
        }
        progress(100, "Done");
    }

    public static void Launch(string dir) { Process.Start(new ProcessStartInfo(Path.Combine(dir, "SchoolOS.exe")) { WorkingDirectory = dir }); }

    // ---------------- uninstall ----------------
    static void Uninstall(string dir)
    {
        StopRunning(dir);
        foreach (var lnk in new[] {
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), "SchoolOS.lnk"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "SchoolOS.lnk") })
            if (File.Exists(lnk) && ShortcutTarget(lnk).StartsWith(dir, StringComparison.OrdinalIgnoreCase)) File.Delete(lnk);
        using (var run = Registry.CurrentUser.OpenSubKey(RunKey, true))
            if (run != null && (run.GetValue(AppName) as string ?? "").IndexOf(dir, StringComparison.OrdinalIgnoreCase) >= 0) run.DeleteValue(AppName, false);
        if (TaskPointsTo(dir)) Run("schtasks.exe", "/Delete /F /TN \"" + TaskName + "\"");
        Registry.CurrentUser.DeleteSubKeyTree(UninstallKey, false);
        // the schoolos: links (notification buttons), if they point at this copy
        using (var cmd = Registry.CurrentUser.OpenSubKey(@"Software\Classes\schoolos\shell\open\command"))
            if (cmd != null && (cmd.GetValue("") as string ?? "").IndexOf(dir, StringComparison.OrdinalIgnoreCase) >= 0)
            { cmd.Close(); Registry.CurrentUser.DeleteSubKeyTree(@"Software\Classes\schoolos", false); }
        // this exe lives in the folder: delete the folder a moment after we exit
        Process.Start(new ProcessStartInfo("cmd.exe", "/c ping 127.0.0.1 -n 3 >nul & rmdir /s /q \"" + dir + "\"") { CreateNoWindow = true, UseShellExecute = false });
    }

    static bool TaskPointsTo(string dir)
    {
        try
        {
            var p = Process.Start(new ProcessStartInfo("schtasks.exe", "/Query /TN \"" + TaskName + "\" /XML") { CreateNoWindow = true, UseShellExecute = false, RedirectStandardOutput = true });
            string xml = p.StandardOutput.ReadToEnd(); p.WaitForExit(5000);
            return xml.IndexOf(dir, StringComparison.OrdinalIgnoreCase) >= 0;
        }
        catch { return false; }
    }

    // stop the SchoolOS server (node), the app window and its WebView2 processes, but only the ones that belong to this folder
    static void StopRunning(string dir)
    {
        try
        {
            using (var q = new ManagementObjectSearcher("SELECT ProcessId, CommandLine, ExecutablePath FROM Win32_Process WHERE Name='node.exe' OR Name='msedge.exe' OR Name='msedgewebview2.exe' OR Name='SchoolOS.exe'"))
                foreach (ManagementObject m in q.Get())
                {
                    string cmd = (m["CommandLine"] as string) ?? "", path = (m["ExecutablePath"] as string) ?? "";
                    if (cmd.IndexOf(dir, StringComparison.OrdinalIgnoreCase) < 0 && path.IndexOf(dir, StringComparison.OrdinalIgnoreCase) < 0) continue;
                    try { Process.GetProcessById(Convert.ToInt32(m["ProcessId"])).Kill(); } catch { }
                }
            Thread.Sleep(600);
        }
        catch { }
    }

    static void Shortcut(string lnk, string target, string dir)
    {
        var t = Type.GetTypeFromProgID("WScript.Shell");
        object shell = Activator.CreateInstance(t);
        object sc = t.InvokeMember("CreateShortcut", BindingFlags.InvokeMethod, null, shell, new object[] { lnk });
        var st = sc.GetType();
        st.InvokeMember("TargetPath", BindingFlags.SetProperty, null, sc, new object[] { target });
        st.InvokeMember("WorkingDirectory", BindingFlags.SetProperty, null, sc, new object[] { dir });
        st.InvokeMember("IconLocation", BindingFlags.SetProperty, null, sc, new object[] { target + ",0" });
        st.InvokeMember("Description", BindingFlags.SetProperty, null, sc, new object[] { "SchoolOS: MySchool, grades and study help" });
        st.InvokeMember("Save", BindingFlags.InvokeMethod, null, sc, null);
    }

    static string ShortcutTarget(string lnk)
    {
        try
        {
            var t = Type.GetTypeFromProgID("WScript.Shell");
            object sc = t.InvokeMember("CreateShortcut", BindingFlags.InvokeMethod, null, Activator.CreateInstance(t), new object[] { lnk });
            return (string)sc.GetType().InvokeMember("TargetPath", BindingFlags.GetProperty, null, sc, null) ?? "";
        }
        catch { return ""; }
    }

    static void Run(string file, string args)
    {
        try { var p = Process.Start(new ProcessStartInfo(file, args) { CreateNoWindow = true, UseShellExecute = false }); p.WaitForExit(15000); } catch { }
    }

    static long DirSize(string d)
    {
        long n = 0;
        try { foreach (var f in Directory.GetFiles(d, "*", SearchOption.AllDirectories)) n += new FileInfo(f).Length; } catch { }
        return n;
    }
}

// ---------------- wizard UI ----------------
class Wizard : Form
{
    static readonly Color Bg = Color.FromArgb(10, 10, 11), Text1 = Color.FromArgb(245, 245, 247), Muted = Color.FromArgb(134, 134, 139), Line = Color.FromArgb(40, 40, 44);
    readonly Panel body = new Panel();
    readonly Btn next = new Btn(true), back = new Btn(false);
    int page;
    readonly Setup.Options opt = new Setup.Options { Dir = Setup.DefaultDir, Startup = true, Desktop = true, StartMenu = true, Task = true };
    TextBox dirBox; CheckBox cStartup, cDesktop, cTask, cLaunch;
    Bar bar; Label status;
    Point drag;

    public Wizard()
    {
        Text = "SchoolOS Setup";
        FormBorderStyle = FormBorderStyle.None;
        StartPosition = FormStartPosition.CenterScreen;
        ClientSize = new Size(720, 470);
        BackColor = Bg; ForeColor = Text1;
        Font = new Font("Segoe UI", 10f);
        DoubleBuffered = true;
        try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }

        var close = new Label { Text = "✕", ForeColor = Muted, Font = new Font("Segoe UI", 11f), AutoSize = true, Location = new Point(684, 14), Cursor = Cursors.Hand };
        close.Click += (s, e) => { if (page != 2) Close(); };
        close.MouseEnter += (s, e) => close.ForeColor = Text1; close.MouseLeave += (s, e) => close.ForeColor = Muted;
        Controls.Add(close);

        body.SetBounds(56, 44, 608, 330);
        body.BackColor = Bg;
        Controls.Add(body);

        next.SetBounds(524, 400, 140, 42);
        back.SetBounds(374, 400, 140, 42);
        back.Text = "Back";
        next.Click += (s, e) => Next();
        back.Click += (s, e) => { page = Math.Max(0, page - 1); ShowPage(page); };
        Controls.Add(next); Controls.Add(back);

        MouseDown += (s, e) => drag = e.Location;
        MouseMove += (s, e) => { if (e.Button == MouseButtons.Left) Location = new Point(Location.X + e.X - drag.X, Location.Y + e.Y - drag.Y); };
        ShowPage(0);
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        var g = e.Graphics; g.SmoothingMode = SmoothingMode.AntiAlias;
        using (var p = new Pen(Line)) g.DrawRectangle(p, 0, 0, Width - 1, Height - 1);
        // step dots
        for (int i = 0; i < 4; i++)
            using (var b = new SolidBrush(i <= page ? Text1 : Line)) Fill(g, b, new Rectangle(56 + i * 34, 416, 26, 4), 2);
    }

    static void Fill(Graphics g, Brush b, Rectangle r, int rad)
    {
        using (var path = Round(r, rad)) g.FillPath(b, path);
    }
    public static GraphicsPath Round(Rectangle r, int rad)
    {
        var p = new GraphicsPath(); int d = rad * 2;
        p.AddArc(r.X, r.Y, d, d, 180, 90); p.AddArc(r.Right - d, r.Y, d, d, 270, 90);
        p.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90); p.AddArc(r.X, r.Bottom - d, d, d, 90, 90); p.CloseFigure();
        return p;
    }

    Label L(string text, float size, Color c, int y, int h, FontStyle st = FontStyle.Regular, string face = "Segoe UI")
    {
        var l = new Label { Text = text, ForeColor = c, Font = new Font(face, size, st), Location = new Point(0, y), Size = new Size(608, h), BackColor = Bg };
        body.Controls.Add(l); return l;
    }
    CheckBox C(string text, bool on, int y)
    {
        var c = new CheckBox { Text = text, Checked = on, ForeColor = Text1, BackColor = Bg, Location = new Point(0, y), Size = new Size(600, 28), FlatStyle = FlatStyle.Flat, Cursor = Cursors.Hand };
        c.FlatAppearance.BorderColor = Muted; c.FlatAppearance.CheckedBackColor = Color.FromArgb(60, 60, 66);
        body.Controls.Add(c); return c;
    }

    void ShowPage(int p)
    {
        page = p; body.Controls.Clear(); back.Visible = p == 1; next.Enabled = true;
        string display = Environment.OSVersion.Version.Major >= 10 ? "Segoe UI Variable Display" : "Segoe UI";
        if (p == 0)
        {
            body.Controls.Add(new Logo { Location = new Point(0, 6), Size = new Size(64, 64) });
            L("SchoolOS", 34f, Text1, 82, 60, FontStyle.Bold, display);
            L("For students of the European School Luxembourg II", 12.5f, Muted, 140, 28);
            L("Your MySchool assignments with your teachers' instructions, your grades and every past report, " +
              "AI study guides for your tests, and your desktop apps with a big clock: in one calm app that starts with Windows.", 11f, Color.FromArgb(210, 210, 215), 186, 70);
            L("After installing, SchoolOS helps you set your name and sign in to your school account. " +
              "Your password is never stored, and everything stays on this computer.", 9.5f, Muted, 266, 50);
            next.Text = "Next";
        }
        else if (p == 1)
        {
            L("Install options", 24f, Text1, 0, 46, FontStyle.Bold, display);
            L("Install folder", 9.5f, Muted, 60, 22);
            dirBox = new TextBox { Text = opt.Dir, Location = new Point(0, 86), Size = new Size(500, 30), BackColor = Color.FromArgb(24, 24, 27), ForeColor = Text1, BorderStyle = BorderStyle.FixedSingle, Font = new Font("Segoe UI", 10.5f) };
            body.Controls.Add(dirBox);
            var browse = new Btn(false) { Text = "Browse…", Location = new Point(510, 82), Size = new Size(98, 34) };
            browse.Click += (s, e) => { using (var f = new FolderBrowserDialog { SelectedPath = dirBox.Text }) if (f.ShowDialog(this) == DialogResult.OK) dirBox.Text = Path.Combine(f.SelectedPath, "SchoolOS"); };
            body.Controls.Add(browse);
            cStartup = C("Start SchoolOS when Windows starts (fullscreen)", opt.Startup, 140);
            cDesktop = C("Put a SchoolOS shortcut on the desktop", opt.Desktop, 174);
            cTask = C("Sync with MySchool every morning at 07:00", opt.Task, 208);
            L("No administrator rights needed. SchoolOS is installed only for you, and you can remove it any time in Windows Settings › Apps.", 9.5f, Muted, 262, 50);
            next.Text = "Install";
        }
        else if (p == 2)
        {
            L("Installing SchoolOS…", 24f, Text1, 0, 46, FontStyle.Bold, display);
            status = L("Getting ready…", 10f, Muted, 70, 24);
            bar = new Bar { Location = new Point(0, 110), Size = new Size(608, 6) };
            body.Controls.Add(bar);
            next.Text = "Installing…"; next.Enabled = false;
        }
        else
        {
            body.Controls.Add(new Logo { Location = new Point(0, 6), Size = new Size(64, 64) });
            L("SchoolOS is installed", 26f, Text1, 82, 52, FontStyle.Bold, display);
            L("When it opens, SchoolOS asks for your name and lets you sign in to MySchool with your school account. " +
              "Press F11 any time to leave or enter fullscreen.", 11f, Color.FromArgb(210, 210, 215), 140, 60);
            cLaunch = C("Open SchoolOS now", true, 214);
            next.Text = "Finish";
        }
        Invalidate();
    }

    void Next()
    {
        if (page == 0) { ShowPage(1); return; }
        if (page == 1)
        {
            opt.Dir = dirBox.Text.Trim(); opt.Startup = cStartup.Checked; opt.Desktop = cDesktop.Checked; opt.Task = cTask.Checked;
            if (opt.Dir.Length < 4) { MessageBox.Show("Choose a folder to install SchoolOS in.", "SchoolOS Setup"); return; }
            ShowPage(2);
            var t = new Thread(() =>
            {
                try
                {
                    Setup.Install(opt, (pct, s) => BeginInvoke((Action)(() => { bar.Value = pct; status.Text = s; })));
                    BeginInvoke((Action)(() => ShowPage(3)));
                }
                catch (Exception ex)
                {
                    BeginInvoke((Action)(() => { MessageBox.Show(this, "Setup could not finish:\n\n" + ex.Message, "SchoolOS Setup", MessageBoxButtons.OK, MessageBoxIcon.Warning); ShowPage(1); }));
                }
            }) { IsBackground = true };
            t.Start();
            return;
        }
        if (page == 3) { if (cLaunch.Checked) Setup.Launch(opt.Dir); Close(); }
    }
}

class Btn : Control
{
    readonly bool primary; bool hover;
    public Btn(bool primary)
    {
        this.primary = primary;
        SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.UserPaint | ControlStyles.SupportsTransparentBackColor, true);
        BackColor = Color.FromArgb(10, 10, 11); Cursor = Cursors.Hand; Font = new Font("Segoe UI Semibold", 10.5f);
        MouseEnter += (s, e) => { hover = true; Invalidate(); }; MouseLeave += (s, e) => { hover = false; Invalidate(); };
    }
    protected override void OnEnabledChanged(EventArgs e) { base.OnEnabledChanged(e); Invalidate(); }
    protected override void OnTextChanged(EventArgs e) { base.OnTextChanged(e); Invalidate(); }
    protected override void OnPaint(PaintEventArgs e)
    {
        var g = e.Graphics; g.SmoothingMode = SmoothingMode.AntiAlias; g.Clear(BackColor);
        var r = new Rectangle(0, 0, Width - 1, Height - 1);
        using (var path = Wizard.Round(r, Height / 2 - 1))
        {
            if (primary)
            {
                int a = Enabled ? 255 : 90;
                using (var b = new LinearGradientBrush(r, Color.FromArgb(a, 255, 255, 255), Color.FromArgb(a, hover ? 235 : 212, hover ? 235 : 212, hover ? 240 : 217), 90f)) g.FillPath(b, path);
            }
            else
            {
                using (var b = new SolidBrush(Color.FromArgb(hover ? 40 : 24, 255, 255, 255))) g.FillPath(b, path);
                using (var p = new Pen(Color.FromArgb(60, 255, 255, 255))) g.DrawPath(p, path);
            }
        }
        TextRenderer.DrawText(g, Text, Font, r, primary ? Color.Black : Color.FromArgb(245, 245, 247), TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter);
    }
}

class Bar : Control
{
    int v; public int Value { get { return v; } set { v = Math.Max(0, Math.Min(100, value)); Invalidate(); } }
    public Bar() { SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.UserPaint, true); BackColor = Color.FromArgb(10, 10, 11); }
    protected override void OnPaint(PaintEventArgs e)
    {
        var g = e.Graphics; g.SmoothingMode = SmoothingMode.AntiAlias; g.Clear(BackColor);
        using (var b = new SolidBrush(Color.FromArgb(40, 40, 44))) using (var p = Wizard.Round(new Rectangle(0, 0, Width - 1, Height - 1), Height / 2)) g.FillPath(b, p);
        int w = (Width - 1) * v / 100;
        if (w > Height) using (var p = Wizard.Round(new Rectangle(0, 0, w, Height - 1), Height / 2)) g.FillPath(Brushes.White, p);
    }
}

class Logo : Control
{
    public Logo() { SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.UserPaint, true); BackColor = Color.FromArgb(10, 10, 11); }
    protected override void OnPaint(PaintEventArgs e)
    {
        var g = e.Graphics; g.SmoothingMode = SmoothingMode.AntiAlias; g.Clear(BackColor);
        var r = new Rectangle(0, 0, Width - 1, Height - 1);
        using (var p = Wizard.Round(r, Width / 3 - 2))
        using (var b = new LinearGradientBrush(r, Color.White, Color.FromArgb(110, 110, 115), 45f)) g.FillPath(b, p);
        int inset = Width / 4;
        using (var p = Wizard.Round(new Rectangle(inset, inset, Width - 2 * inset - 1, Height - 2 * inset - 1), Width / 9)) g.FillPath(Brushes.Black, p);
    }
}

// appscan.exe: lists the shortcuts and programs on the Windows desktop (yours + Public) as JSON,
// each with its real icon as a 96px PNG (base64). Used by SchoolOS to show your apps.
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

static class AppScan
{
    [ComImport, Guid("bcc18b79-ba16-442f-80c4-8a59c30c463b"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IShellItemImageFactory { void GetImage(SIZE size, int flags, out IntPtr phbm); }
    [StructLayout(LayoutKind.Sequential)] struct SIZE { public int cx, cy; }
    [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
    static extern void SHCreateItemFromParsingName(string path, IntPtr pbc, [MarshalAs(UnmanagedType.LPStruct)] Guid riid, [MarshalAs(UnmanagedType.Interface)] out IShellItemImageFactory ppv);
    [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr h);

    static readonly string[] Exts = { ".lnk", ".url", ".exe", ".appref-ms" };

    [STAThread]
    static int Main()
    {
        Console.OutputEncoding = new UTF8Encoding(false);
        var dirs = new[] {
            Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory),
            Environment.GetFolderPath(Environment.SpecialFolder.CommonDesktopDirectory)
        };
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var sb = new StringBuilder("[");
        bool first = true;
        foreach (var dir in dirs)
        {
            if (string.IsNullOrEmpty(dir) || !Directory.Exists(dir)) continue;
            foreach (var file in Directory.GetFiles(dir))
            {
                string ext = Path.GetExtension(file).ToLowerInvariant();
                if (Array.IndexOf(Exts, ext) < 0) continue;
                string name = Path.GetFileNameWithoutExtension(file);
                if (!seen.Add(name)) continue;
                string icon = "";
                try { icon = IconPng(file, 96); } catch { }
                if (!first) sb.Append(',');
                first = false;
                sb.Append("{\"name\":").Append(Json(name)).Append(",\"path\":").Append(Json(file)).Append(",\"icon\":").Append(Json(icon)).Append('}');
            }
        }
        sb.Append(']');
        Console.Write(sb.ToString());
        return 0;
    }

    static string IconPng(string file, int size)
    {
        IShellItemImageFactory f;
        SHCreateItemFromParsingName(file, IntPtr.Zero, typeof(IShellItemImageFactory).GUID, out f);
        IntPtr h;
        f.GetImage(new SIZE { cx = size, cy = size }, 0x1 /* BIGGERSIZEOK */ | 0x4 /* ICONONLY */, out h);
        try
        {
            using (var raw = Image.FromHbitmap(h))
            using (var argb = WithAlpha(raw))
            using (var ms = new MemoryStream())
            {
                argb.Save(ms, ImageFormat.Png);
                return Convert.ToBase64String(ms.ToArray());
            }
        }
        finally { DeleteObject(h); }
    }

    // FromHbitmap drops the alpha channel; reread the same bits as ARGB
    static Bitmap WithAlpha(Bitmap bmp)
    {
        var rect = new Rectangle(0, 0, bmp.Width, bmp.Height);
        var data = bmp.LockBits(rect, ImageLockMode.ReadOnly, bmp.PixelFormat);
        try
        {
            if (Image.GetPixelFormatSize(bmp.PixelFormat) < 32) return new Bitmap(bmp);
            using (var view = new Bitmap(data.Width, data.Height, data.Stride, PixelFormat.Format32bppArgb, data.Scan0))
                return new Bitmap(view);
        }
        finally { bmp.UnlockBits(data); }
    }

    static string Json(string s)
    {
        var b = new StringBuilder("\"");
        foreach (char c in s)
        {
            if (c == '"' || c == '\\') b.Append('\\').Append(c);
            else if (c < 0x20) b.AppendFormat("\\u{0:x4}", (int)c);
            else b.Append(c);
        }
        return b.Append('"').ToString();
    }
}

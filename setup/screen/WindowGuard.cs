// Local window identity and physical stop switch. No capture, injection,
// keyboard log, shell, or network access. One process per approved task.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Automation;
using System.Windows.Forms;

internal sealed class WindowGuard : Form {
    private delegate bool Visitor(IntPtr h, IntPtr data);
    private delegate void Listener(IntPtr hook, uint code, IntPtr h, int obj, int child, uint thread, uint time);
    [DllImport("user32")] static extern bool SetProcessDpiAwarenessContext(IntPtr mode);
    [DllImport("user32")] static extern bool EnumWindows(Visitor visit, IntPtr data);
    [DllImport("user32")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32")] static extern bool IsIconic(IntPtr h);
    [DllImport("user32")] static extern bool IsWindowEnabled(IntPtr h);
    [DllImport("dwmapi", EntryPoint="DwmGetWindowAttribute")]
    static extern int DwmGetFrame(IntPtr h, int kind, out Box r, int size);
    [DllImport("user32")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32")] static extern bool GetCursorPos(out Point point);
    [DllImport("user32")] static extern bool GetGUIThreadInfo(uint thread, ref Gui gui);
    [DllImport("user32")] static extern bool ClientToScreen(IntPtr h, ref Point point);
    [StructLayout(LayoutKind.Sequential)] struct Gui {
        public int cbSize, flags;
        public IntPtr active, focus, capture, menuOwner, moveSize, caret;
        public Box cursor;
    }
    [DllImport("user32")] static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32")] static extern IntPtr GetAncestor(IntPtr h, int flags);
    [DllImport("user32")] static extern IntPtr WindowFromPoint(Point p);
    [DllImport("user32")] static extern IntPtr GetWindowLongPtr(IntPtr h, int index);
    [DllImport("user32")] static extern bool GetComboBoxInfo(IntPtr h, ref Combo info);
    [StructLayout(LayoutKind.Sequential)] struct Combo {
        public int size;
        public Box item, button;
        public int state;
        public IntPtr handle, edit, list;
    }
    [DllImport("user32")] static extern uint GetWindowThreadProcessId(IntPtr h, out int who);
    [DllImport("user32", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder value, int size);
    [DllImport("user32", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder value, int size);
    [DllImport("dwmapi")] static extern int DwmGetWindowAttribute(IntPtr h, int kind, out int value, int size);
    private delegate IntPtr PointerListener(int code, IntPtr message, IntPtr info);
    [DllImport("user32")] static extern IntPtr SetWindowsHookEx(int type, PointerListener fn, IntPtr module, uint thread);
    [DllImport("user32")] static extern IntPtr CallNextHookEx(IntPtr handle, int code, IntPtr message, IntPtr info);
    [DllImport("user32")] static extern bool UnhookWindowsHookEx(IntPtr hook);
    [DllImport("kernel32")] static extern IntPtr GetModuleHandle(string name);
    [DllImport("user32")] static extern bool RegisterHotKey(IntPtr h, int id, uint modifiers, uint key);
    [DllImport("user32")] static extern bool RegisterRawInputDevices(Device[] devices, uint count, uint size);
    [DllImport("user32")] static extern uint GetRawInputData(IntPtr raw, uint command, IntPtr buffer, ref uint size, uint header);
    [DllImport("user32")] static extern IntPtr SetWinEventHook(uint first, uint last, IntPtr lib, Listener fn, uint process, uint thread, uint flags);
    [DllImport("user32")] static extern bool UnhookWinEvent(IntPtr hook);
    [StructLayout(LayoutKind.Sequential)] struct Box { public int left, top, right, bottom; }
    [StructLayout(LayoutKind.Sequential)] struct Device { public ushort page, usage; public uint flags; public IntPtr window; }
    public sealed class Entry {
        public string id {get;set;}
        public int pid {get;set;}
        public string born {get;set;}
        public string app {get;set;}
        public string title {get;set;}
        public string kind {get;set;}
        public bool remote {get;set;}
        public bool pinned {get;set;}
        public bool previous {get;set;}
    }
    public sealed class Request {
        public string op {get;set;}
        public uint priorThread {get;set;}
        public string[] exclude {get;set;}
        public string[] remote {get;set;}
        public Entry window {get;set;}
        public string mode {get;set;}
        public string provider {get;set;}
        public string action {get;set;}
        public string automationId {get;set;}
        public string elementName {get;set;}
        public int x {get;set;}
        public int y {get;set;}
        public int toX {get;set;}
        public int toY {get;set;}
        public string image {get;set;}
        public string previous {get;set;}
        public int pixelToY {get;set;}
        public int pixelX {get;set;}
        public int pixelY {get;set;}
    }
    static readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = 8 * 1024 * 1024 };
    static readonly Regex forbidden = new Regex(@"^(?:harbor|WindowGuard|electron|deskdive|chrome|chromium|brave|msedge|msedgewebview2|firefox|iexplore|island.*|vivaldi|opera.*|waterfox|arc|zen|librewolf|explorer|shellexperiencehost|lockapp|logonui|credentialuibroker|consent|cmd|conhost|wt|windowsterminal|powershell(?:_ise)?|pwsh|mintty|pythonw?|regedit|mmc|taskmgr|mstsc|msrdc|vmconnect|vmware.*|virtualbox.*|keepass.*|1password|bitwarden|lastpass|anydesk|teamviewer.*)$", RegexOptions.IgnoreCase);
    static readonly Regex restricted = new Regex(@"\b(?:password|passcode|sign[ -]?in|log[ -]?in|windows security|credential|authentication|remote desktop|verification code|unlock)\b", RegexOptions.IgnoreCase);
    static string[] excluded = {}, allowedRemote = {};
    static int WindowPid(IntPtr h) {
        int pid;
        return GetWindowThreadProcessId(h, out pid) == 0 ? 0 : pid;
    }
    static string ClassName(IntPtr h) {
        var b = new StringBuilder(512);
        GetClassName(h, b, b.Capacity);
        return b.ToString();
    }
    static Entry Identify(IntPtr h) {
        int hidden;
        if (h == IntPtr.Zero || !IsWindowVisible(h) || IsIconic(h) || !IsWindowEnabled(h) ||
            DwmGetWindowAttribute(h, 14, out hidden, 4) != 0 || hidden != 0) return null;
        var text = new StringBuilder(4096);
        if (GetWindowText(h, text, text.Capacity) < 1 || text.Length == 4095) return null;
        string title = text.ToString(), kind = ClassName(h);
        if (kind == "" || kind == "ConsoleWindowClass" || restricted.IsMatch(title)) return null;
        int pid = WindowPid(h);
        using (var p = Process.GetProcessById(pid)) {
            string app = p.ProcessName;
            if (forbidden.IsMatch(app)) return null;
            string identity = app + " " + title + " " + kind;
            if (excluded.Any(s => identity.IndexOf(s, StringComparison.OrdinalIgnoreCase) >= 0)) return null;
            bool remote = Regex.IsMatch(identity, @"wfica|citrix|wfcrun|cdviewer|ica client", RegexOptions.IgnoreCase);
            if (remote && !allowedRemote.Contains(title, StringComparer.OrdinalIgnoreCase)) return null;
            return new Entry {id="w-" + h.ToInt64(), pid=pid, born=p.StartTime.ToUniversalTime().Ticks.ToString(),
                              app=app, title=title, kind=kind, remote=remote, pinned=(GetWindowLongPtr(h,-20).ToInt64() & 8) != 0};
        }
    }

    readonly Entry chosen;
    readonly IntPtr target;
    readonly bool watch;
    readonly IntPtr originalFront;
    Point originalPosition;
    bool frontUnchanged = true, pointerUnchanged;
    readonly Listener listener;
    IntPtr hook, mouse;
    PointerListener pointer;
    Point origin;
    Label mark;
    string owner;
    int stopped;

    static readonly StreamWriter output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)) { AutoFlush=true };
    static void Write(object data) {
        lock (output) {
            try { output.WriteLine(json.Serialize(data)); }
            catch { Environment.Exit(2); }
        }
    }
    void StopNow(string reason) {
        if (Interlocked.Exchange(ref stopped, 1) != 0) return;
        Write(new {stopped=reason});
        if (hook != IntPtr.Zero) UnhookWinEvent(hook);
        if (mouse != IntPtr.Zero) UnhookWindowsHookEx(mouse);
        Application.ExitThread();
    }
    protected override bool ShowWithoutActivation { get { return true; } }
    protected override CreateParams CreateParams {
        get {
            var cp = base.CreateParams;
            cp.ExStyle |= 0x08000000 | 0x80; // WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW
            return cp;
        }
    }
    // Windows can give a precision touchpad and an injected event the same
    // null raw device handle. Check the event's own injection flag. Pass all
    // input through. Never suppress the person's click or record a path.
    IntPtr Pointer(int code, IntPtr message, IntPtr info) {
        if (code == 0 && stopped == 0) {
            var next = new Point(Marshal.ReadInt32(info), Marshal.ReadInt32(info, 4));
            bool generated = (Marshal.ReadInt32(info, 12) & 1) != 0;
            if (generated) origin = next;
            else {
                long x = next.X - origin.X, y = next.Y - origin.Y;
                // Same six pixel tolerance as the pinned engine. A physical
                // button or wheel always revokes the pass immediately.
                if (message.ToInt32() != 0x200 || x*x + y*y > 36) {
                    try { BeginInvoke((Action)delegate { StopNow("mouse"); }); } catch { }
                }
            }
        }
        return CallNextHookEx(IntPtr.Zero, code, message, info);
    }
    protected override void WndProc(ref Message msg) {
        if (msg.Msg == 0x312) StopNow("escape");
        if (msg.Msg == 0xff) {
            // Any physical key down ends this job. No keystrokes are saved.
            uint n = 128;
            IntPtr buf = Marshal.AllocHGlobal((int)n);
            try {
                uint bytes = GetRawInputData(msg.LParam, 0x10000003, buf, ref n, 24);
                if (bytes == UInt32.MaxValue || bytes < 32) StopNow("input");
                else if (Marshal.ReadIntPtr(buf, 8) != IntPtr.Zero && Marshal.ReadInt32(buf) == 1 &&
                    (Marshal.ReadInt16(buf, 26) & 1) == 0) StopNow("keyboard");
            } finally { Marshal.FreeHGlobal(buf); }
        }
        base.WndProc(ref msg);
    }
    void Arm() {
        IntPtr h = Handle;
        var devices = new [] { new Device {page=1, usage=6, flags=0x100, window=h} };
        if (!RegisterRawInputDevices(devices, 1, (uint)Marshal.SizeOf(typeof(Device)))) throw new Exception("Stop is unavailable");
        if (watch) {
            if (!RegisterHotKey(h, 9, 0x4000, 27)) throw new Exception("Escape is unavailable");
            hook = SetWinEventHook(3, 3, IntPtr.Zero, listener, 0, 0, 0);
            if (hook == IntPtr.Zero) throw new Exception("Cannot follow focus");
            pointer = Pointer;
            if (!GetCursorPos(out origin)) throw new Exception("Cannot watch for a stop");
            mouse = SetWindowsHookEx(14, pointer, GetModuleHandle(null), 0);
            if (mouse == IntPtr.Zero) throw new Exception("Cannot watch for a stop");
        }
    }
    WindowGuard(Request start) {
        chosen = start.window;
        target = new IntPtr(Int64.Parse(chosen.id.Substring(2)));
        watch = start.mode == "watch";
        if (!watch) {
            originalFront = GetForegroundWindow();
            pointerUnchanged = GetCursorPos(out originalPosition);
        }
        listener = delegate(IntPtr cookie, uint code, IntPtr h, int obj, int child, uint thread, uint time) {
            if (h != target) StopNow("focus");
        };
        Verify(false);
        if (!watch && chosen.remote) throw new Exception("Remote apps require watched mode");
        if (watch) {
            if (GetForegroundWindow() != target && !SetForegroundWindow(target)) throw new Exception("Switch to the app first");
            Verify(true);
            MakeMark(start.provider);
        }
        Arm();
    }
    sealed class Caption : Label {
        protected override void OnPaint(PaintEventArgs e) {
            var flags = TextFormatFlags.VerticalCenter | TextFormatFlags.SingleLine | TextFormatFlags.NoPrefix;
            var caption = Text;
            var space = new Size(Int32.MaxValue, Height);
            if (TextRenderer.MeasureText(e.Graphics, caption, Font, space, flags).Width > Width) {
                var words = caption.Split(new [] {' '}, StringSplitOptions.RemoveEmptyEntries);
                string prefix = "";
                foreach (var word in words) {
                    var next = prefix == "" ? word : prefix + " " + word;
                    if (TextRenderer.MeasureText(e.Graphics, next + "\u2026", Font, space, flags).Width > Width) break;
                    prefix = next;
                }
                if (prefix != "") caption = prefix.TrimEnd(' ', '\u00b7') + "\u2026";
            }
            TextRenderer.DrawText(e.Graphics, caption, Font, ClientRectangle, ForeColor, flags | TextFormatFlags.EndEllipsis);
        }
    }
    Rectangle strip;
    string CaptionText() { return owner + " is using " + chosen.app + "  \u00b7  " + chosen.title; }
    protected override void OnPaint(PaintEventArgs e) {
        base.OnPaint(e);
        using (var fill = new SolidBrush(Color.FromArgb(19,31,53))) e.Graphics.FillRectangle(fill, strip);
        using (var pen = new Pen(Color.FromArgb(154,192,255), 2))
            e.Graphics.DrawRectangle(pen, strip.Left+1, strip.Top+1, strip.Width-2, strip.Height-2);
    }
    void MakeMark(string provider) {
        owner = provider;
        Text = "Harbor screen control";
        FormBorderStyle = FormBorderStyle.None;
        ShowInTaskbar = false;
        StartPosition = FormStartPosition.Manual;
        TopMost = true;
        AutoScaleMode = AutoScaleMode.None;
        var area = Screen.FromHandle(target).WorkingArea;
        float scale;
        using (var graphics = Graphics.FromHwnd(target)) scale = graphics.DpiX / 96f;
        int w = Math.Min((int)(642 * scale), area.Width - 12), h = (int)(32 * scale);
        if (w < 224 * scale) throw new Exception("No room for the stop button");
        Point client = Point.Empty;
        if (!ClientToScreen(target, ref client)) throw new Exception("No client area");
        int margin = client.Y - area.Top;
        // Stay above the actual client area, even for a maximized window.
        // A borderless window needs the opposite edge for its stop strip.
        if (margin >= 20 * scale) h = Math.Min(h, margin);
        int top = margin >= h ? 0 : area.Height - h;
        int left = (area.Width - w) / 2;
        strip = new Rectangle(left,top,w,h);
        Bounds = area;
        BackColor = Color.FromArgb(88,149,242);
        // One non-activating window. Windows clips the interior out of both
        // paint and hit-testing. The thin outline identifies the chosen app.
        var outline = Rectangle.Intersect(BoundsOf(target),area);
        outline.Offset(-area.Left,-area.Top);
        int edge = Math.Max(2,(int)Math.Round(1.5*scale));
        var shape = new Region(outline);
        shape.Exclude(Rectangle.Inflate(outline,-edge,-edge));
        shape.Union(strip);
        Region = shape;
        int button = (int)(91*scale), hint = w > 509*scale ? (int)(196*scale) : 0;
        int gap = (int)(11*scale);
        mark = new Caption {
            Text = CaptionText(), UseMnemonic=false,
            Font = new Font("Segoe UI", 9f, FontStyle.Bold), ForeColor = Color.White,
            BackColor=Color.FromArgb(19,31,53), TextAlign=ContentAlignment.MiddleLeft,
            Bounds = new Rectangle(left+gap, top+2, w-button-hint-2*gap, h-4)
        };
        if (hint > 0) Controls.Add(new Caption {
            Text="Click, move, or type to stop", Font=new Font("Segoe UI",9f), ForeColor=Color.FromArgb(203,220,248),
            BackColor=Color.FromArgb(19,31,53),
            Bounds=new Rectangle(left+w-button-hint,top+2,hint-gap,h-4)
        });
        var stop = new Button {
            Text = "Stop   Esc", AccessibleName = "Stop screen control",
            FlatStyle = FlatStyle.Flat, ForeColor = Color.White, BackColor = Color.FromArgb(178,39,52),
            Font = new Font("Segoe UI", 9f, FontStyle.Bold), Padding=Padding.Empty,
            Bounds = new Rectangle(left+w-button, top+2, button-2, h-4)
        };
        stop.FlatAppearance.BorderSize = 0;
        stop.Click += delegate { StopNow("stop"); };
        Controls.Add(mark);
        Controls.Add(stop);
    }
    void Verify(bool active) {
        var e = Identify(target);
        if (e == null || e.pid != chosen.pid || e.born != chosen.born || e.kind != chosen.kind ||
            e.app != chosen.app || ((!active || chosen.remote) && e.title != chosen.title) || e.id != chosen.id || e.remote != chosen.remote)
            throw new Exception("Window changed");
        if (watch && active && GetForegroundWindow() != target) throw new Exception("Window is no longer active");
        if (active && e.title != chosen.title) {
            chosen.title = e.title;
            if (mark != null) mark.BeginInvoke((Action)delegate { mark.Text = CaptionText(); });
        }
    }

    bool SameMenu(IntPtr h) {
        if (h == IntPtr.Zero || WindowPid(h) != chosen.pid) return false;
        var kind = ClassName(h);
        int process;
        if (GetWindowThreadProcessId(h, out process) != GetWindowThreadProcessId(target, out process)) return false;
        if (kind == "#32768") return true;
        if (kind == "tooltips_class32" || kind.StartsWith("WindowsForms10.tooltips_class32.")) return true;
        if (kind == "ComboLBox") {
            if (GetAncestor(h, 3) == target) return true;
            var info = new Gui {cbSize=Marshal.SizeOf(typeof(Gui))};
            if (!GetGUIThreadInfo(GetWindowThreadProcessId(target, out process), ref info) ||
                info.focus == IntPtr.Zero || GetAncestor(info.focus, 2) != target) return false;
            var combo = new Combo {size=Marshal.SizeOf(typeof(Combo))};
            return GetComboBoxInfo(info.focus, ref combo) && combo.list == h;
        }
        if (!kind.StartsWith("WindowsForms10.") || GetAncestor(h, 3) != target) return false;
        try { return AutomationElement.FromHandle(h).Current.ControlType == ControlType.Menu; }
        catch { return false; }
    }
    Rectangle BoundsOf(IntPtr h) {
        Box box;
        // GetWindowRect includes the invisible resize border. In a maximized
        // or snapped window this can overlap an unrelated topmost window.
        if (DwmGetFrame(h, 9, out box, 16) != 0) throw new Exception("Window is not available");
        return Rectangle.FromLTRB(box.left, box.top, box.right, box.bottom);
    }
    Rectangle VisibleArea() {
        var region = Rectangle.Intersect(BoundsOf(target), Screen.FromHandle(target).WorkingArea);
        if (region.Width < 32 || region.Height < 32) throw new Exception("Window is off the screen");
        bool reached = false, covered = false;
        int self;
        using (var process = Process.GetCurrentProcess()) self = process.Id;
        EnumWindows((h, data) => {
            if (h == target) { reached = true; return false; }
            int hidden;
            if ((WindowPid(h) == chosen.pid && ClassName(h) == "SysShadow") ||
                WindowPid(h) == self || !IsWindowVisible(h) || IsIconic(h) || SameMenu(h) ||
                (DwmGetWindowAttribute(h, 14, out hidden, 4) == 0 && hidden != 0)) return true;
            try { if (region.IntersectsWith(BoundsOf(h))) covered = true; }
            catch { covered = true; }
            return !covered;
        }, IntPtr.Zero);
        if (!reached || covered) throw new Exception("Window is covered");
        return region;
    }
    object PointInfo(Rectangle area, int x, int y, bool drag) {
        var point = new Point(x, y);
        var h = WindowFromPoint(point);
        var root = GetAncestor(h, 2);
        if (!area.Contains(point) || WindowPid(h) != chosen.pid || (root != target && !SameMenu(root)))
            throw new Exception("Point outside the window");
        return Describe(AutomationElement.FromPoint(new System.Windows.Point(x, y)), false, drag);
    }
    // A control with the same name in several rows is identified by the
    // adjacent text too. Resolve it again on the final read before acting.
    string RowLabel(AutomationElement button) {
        var parent = AutomationElement.FromHandle(target);
        if (parent == null) throw new Exception("No control group");
        var name = button.Current.Name;
        var copies = parent.FindAll(TreeScope.Descendants, new AndCondition(
            new PropertyCondition(AutomationElement.ControlTypeProperty, button.Current.ControlType),
            new PropertyCondition(AutomationElement.NameProperty, name)));
        if (copies.Count < 2) return null;
        var r = button.Current.BoundingRectangle;
        var cells = parent.FindAll(TreeScope.Descendants, new PropertyCondition(
            AutomationElement.ControlTypeProperty, ControlType.Text));
        double best = Double.PositiveInfinity;
        string match = null;
        foreach (AutomationElement cell in cells) {
            var info = cell.Current;
            var box = info.BoundingRectangle;
            if (info.IsPassword || info.IsOffscreen || info.ProcessId != chosen.pid ||
                box.IsEmpty || box.Right > r.Left || String.IsNullOrWhiteSpace(info.Name)) continue;
            var gap = r.Left - box.Right;
            if (gap < best && box.Top <= r.Top + r.Height/2 && box.Bottom >= r.Top + r.Height/2) {
                best = gap;
                match = info.Name;
            }
        }
        if (match == null) throw new Exception("Ambiguous button");
        return match;
    }
    object Describe(AutomationElement element, bool typing, bool drag) {
        if (element == null) throw new Exception("Unknown control");
        var labels = new List<string>();
        var leaf = element;
        var first = leaf.Current;
        for (int depth = 0; element != null && depth < 14; depth++) {
            var info = element.Current;
            if (info.ProcessId != chosen.pid || info.IsPassword || !info.IsEnabled)
                throw new Exception("Protected control");
            if (info.ControlType == ControlType.Window) break;
            if (info.ControlType == ControlType.TitleBar) throw new Exception("Title bar");
            if (!String.IsNullOrWhiteSpace(info.Name)) labels.Add(info.Name);
            element = TreeWalker.ControlViewWalker.GetParent(element);
        }
        if (typing) {
            if (!first.HasKeyboardFocus) throw new Exception("Not the focused field");
            if (first.ControlType != ControlType.Edit) {
                if (first.ControlType != ControlType.Document || !Writable(leaf, false))
                    throw new Exception("Not an editable field");
            }
        }
        if (!typing && !drag && (first.ControlType == ControlType.Pane || first.ControlType == ControlType.Window ||
            first.ControlType == ControlType.Custom || first.ControlType == ControlType.Document))
            throw new Exception("Unknown target");
        var type = first.ControlType;
        bool namedAction = type == ControlType.Button || type == ControlType.CheckBox ||
            type == ControlType.Hyperlink || type == ControlType.RadioButton;
        var row = !drag && !typing && !chosen.remote && namedAction && !String.IsNullOrWhiteSpace(first.Name)
            ? RowLabel(leaf) : null;
        return new {labels, name=first.Name, row, role=chosen.remote ? "RemoteSurface" : first.ControlType.ProgrammaticName};
    }
    Rectangle Caret(Rectangle region, Request req) {
        int process;
        var info = new Gui {cbSize=Marshal.SizeOf(typeof(Gui))};
        var thread = GetWindowThreadProcessId(target, out process);
        if (thread == 0 || !GetGUIThreadInfo(thread, ref info) || info.caret == IntPtr.Zero ||
            info.caret != info.focus || WindowPid(info.caret) != chosen.pid || req.action != "click")
            return Rectangle.Empty;
        var p = new Point(info.cursor.left, info.cursor.top);
        if (!ClientToScreen(info.caret, ref p) || !region.Contains(p)) return Rectangle.Empty;
        var rect = new Rectangle(p.X-region.X, p.Y-region.Y, info.cursor.right-info.cursor.left, info.cursor.bottom-info.cursor.top);
        if (rect.Width < 0 || rect.Width > 18 || rect.Height < 1 || rect.Height > 112 ||
            Math.Abs(req.x-p.X)<100) return Rectangle.Empty;
        return rect;
    }
    bool Writable(AutomationElement field, bool requireEmpty) {
        object data;
        if (field.TryGetCurrentPattern(ValuePattern.Pattern, out data)) {
            var value = ((ValuePattern)data).Current;
            return !value.IsReadOnly && (!requireEmpty || value.Value == "");
        }
        // A native multiline edit can be a Document with only TextPattern.
        // Query at most the first character, only to distinguish blank.
        if (!field.TryGetCurrentPattern(TextPattern.Pattern, out data)) return false;
        var range = ((TextPattern)data).DocumentRange;
        return Object.Equals(range.GetAttributeValue(TextPattern.IsReadOnlyAttribute), false) &&
            (!requireEmpty || range.GetText(1) == "");
    }
    bool IsEmptyField(Request req) {
        if (String.IsNullOrWhiteSpace(req.automationId) || String.IsNullOrWhiteSpace(req.elementName)) return false;
        var matches = AutomationElement.FromHandle(target).FindAll(TreeScope.Descendants, new AndCondition(
            new PropertyCondition(AutomationElement.AutomationIdProperty, req.automationId),
            new PropertyCondition(AutomationElement.NameProperty, req.elementName),
            new OrCondition(new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Edit),
                new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Document))));
        if (matches.Count != 1) return false;
        var field = matches[0];
        var traits = field.Current;
        return !traits.IsPassword && traits.ProcessId == chosen.pid && traits.IsEnabled && Writable(field, true);
    }
    object Check(Request req) {
        Verify(true);
        if (!watch) {
            Point current;
            frontUnchanged &= originalFront != IntPtr.Zero && GetForegroundWindow() == originalFront;
            pointerUnchanged &= GetCursorPos(out current) && current == originalPosition;
            bool empty = req.action == "type" && IsEmptyField(req);
            Verify(true);
            return new {ok=true, title=chosen.title, frontUnchanged, pointerUnchanged, empty};
        }
        var r = VisibleArea();
        var fields = new List<object>();
        if (chosen.remote && req.action != null) {
            if (req.action != "click" && req.action != "right") throw new Exception("Unknown remote action");
            var control = PointInfo(r, req.x, req.y, true);
            if (control == null) throw new Exception("Unknown control");
            fields.Add(control);
            fields.Add(RemoteLabel.Inspect(req.image, req.pixelX, req.pixelY));
        } else if (req.action == "key" || req.action == "type") {
            var focused = AutomationElement.FocusedElement;
            fields.Add(Describe(focused, req.action == "type", req.action == "key"));
        } else if (req.action != null) {
            fields.Add(PointInfo(r, req.x, req.y, req.action == "drag" || req.action == "scroll"));
            if (req.action == "drag") fields.Add(PointInfo(r, req.toX, req.toY, true));
        }
        Verify(true);
        bool stable = req.previous == null || RemoteLabel.SameRows(req.previous, req.image,
            req.pixelY, req.action == "drag" ? req.pixelToY : req.pixelY, Caret(r, req), r.Size);
        return new {ok=true, stable, title=chosen.title, roi=new {x=r.X, y=r.Y, width=r.Width, height=r.Height}, fields};
    }
    void Read(StreamReader input) {
        try {
            string line;
            while (stopped == 0 && (line = input.ReadLine()) != null) {
                var request = json.Deserialize<Request>(line);
                if (request.op != "check") break;
                var result = Check(request);
                if (stopped == 0) Write(result);
            }
        } catch (Exception) {
            if (stopped == 0) Write(new {ok=false});
        }
        try { BeginInvoke((Action)delegate { StopNow("closed"); }); } catch { }
    }
    [STAThread]
    public static int Main() {
        try {
            if (!Environment.Is64BitProcess || !SetProcessDpiAwarenessContext(new IntPtr(-4))) return 1;
            Application.EnableVisualStyles();
            var input = new StreamReader(Console.OpenStandardInput(), Encoding.UTF8);
            var start = json.Deserialize<Request>(input.ReadLine());
            excluded = start.exclude ?? excluded;
            allowedRemote = start.remote ?? allowedRemote;
            if (start.op == "list") {
                var windows = new List<Entry>();
                var gui = new Gui {cbSize=Marshal.SizeOf(typeof(Gui))};
                int pid;
                var last = start.priorThread != 0 && GetGUIThreadInfo(start.priorThread, ref gui)
                    && gui.active != IntPtr.Zero && GetWindowThreadProcessId(gui.active,out pid) == start.priorThread
                    ? gui.active : IntPtr.Zero;
                // A deactivated thread can already have cleared its active
                // HWND. Only its unique, visible top-level application window
                // can replace that missing handle. Count protected windows too.
                var owned = new List<IntPtr>();
                EnumWindows((h, data) => {
                    try {
                        if (last == IntPtr.Zero && start.priorThread != 0 && IsWindowVisible(h) &&
                            GetWindowThreadProcessId(h, out pid) == start.priorThread &&
                            (GetWindowLongPtr(h, -20).ToInt64() & 0x80) == 0) owned.Add(h);
                        var e = Identify(h);
                        if (e != null) { e.previous = h == last; windows.Add(e); }
                    } catch { }
                    return true;
                }, IntPtr.Zero);
                if (owned.Count == 1) {
                    var only = "w-" + owned[0].ToInt64();
                    foreach (var entry in windows) entry.previous = entry.id == only;
                }
                Write(new {ok=true, windows});
                return 0;
            }
            if (start.op != "begin" || (start.mode != "background" && start.mode != "watch")) return 1;
            using (var guard = new WindowGuard(start)) {
                if (guard.watch) guard.Show();
                guard.Verify(true);
                guard.BeginInvoke((Action)delegate {
                    Write(new {ok=true});
                    var reader = new Thread(() => guard.Read(input)) { IsBackground=true };
                    reader.SetApartmentState(ApartmentState.MTA);
                    reader.Start();
                });
                Application.Run();
                GC.KeepAlive(guard.listener);
                GC.KeepAlive(guard.pointer);
            }
            return 0;
        } catch { Write(new {ok=false}); return 1; }
    }
}

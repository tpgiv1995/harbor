// Some published apps expose a single surface. Read the chosen app's
// already-cropped picture locally. Do not take another desktop screenshot.
using System;
using System.Collections.Generic;
using System.IO;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Threading;
using Windows.Storage.Streams;
using Windows.Graphics.Imaging;
using Windows.Media.Ocr;

internal static class RemoteLabel {
    // Decode only if two successive local views differ. Keep the entire
    // target row, including a nearby label, in the comparison. A view with
    // a changing clock elsewhere can still be used.
    public static bool SameRows(string previous, string image, int start, int end, Rectangle caret, Size window) {
        using (var a = new MemoryStream(Convert.FromBase64String(previous)))
        using (var b = new MemoryStream(Convert.FromBase64String(image)))
        using (var old = new Bitmap(a))
        using (var next = new Bitmap(b)) {
            if (old.Size != next.Size || old.Width > 1440 || old.Height > 900) return false;
            int top = Math.Max(0, Math.Min(start,end) - 36);
            int bottom = Math.Min(old.Height, Math.Max(start,end) + 37);
            var rect = Rectangle.FromLTRB(0, top, old.Width, bottom);
            var format = PixelFormat.Format32bppArgb;
            var first = old.LockBits(rect, ImageLockMode.ReadOnly, format);
            var second = next.LockBits(rect, ImageLockMode.ReadOnly, format);
            try {
                if (first.Stride != old.Width*4 || first.Stride != second.Stride) return false;
                int length = first.Stride * rect.Height;
                var original = new byte[length];
                var current = new byte[length];
                Marshal.Copy(first.Scan0, original, 0, length);
                Marshal.Copy(second.Scan0, current, 0, length);
                // A blinking caret can change the JPEG blocks beside it. It
                // must belong to the current field well away from the click.
                var blink = Rectangle.Empty;
                if (!caret.IsEmpty) {
                    blink = Rectangle.FromLTRB(caret.Left*old.Width/window.Width, caret.Top*old.Height/window.Height,
                        caret.Right*old.Width/window.Width, caret.Bottom*old.Height/window.Height);
                    blink.Inflate(16,16);
                }
                for (int i=0; i<length; i++) if (original[i] != current[i] &&
                    !blink.Contains((i%first.Stride)/4, top+i/first.Stride)) return false;
                return true;
            } finally { old.UnlockBits(first); next.UnlockBits(second); }
        }
    }
    public static object Inspect(string image, int x, int y) {
        var pixels = Convert.FromBase64String(image);
        using (var stream = new MemoryStream(pixels))
        using (var source = new Bitmap(stream)) {
            int w = source.Width, h = source.Height;
            if (w < 32 || h < 32 || w > 1440 || h > 900 || x < 0 || x >= w || y < 0 || y >= h)
                throw new Exception("Unknown image");
            var rect = new Rectangle(0, 0, w, h);
            var data = source.LockBits(rect, ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
            var bytes = new byte[w * h * 4];
            try {
                if (data.Stride != w * 4) throw new Exception("Unknown image layout");
                Marshal.Copy(data.Scan0, bytes, 0, bytes.Length);
            } finally { source.UnlockBits(data); }
            IBuffer buffer;
            using (var writer = new DataWriter()) {
                writer.WriteBytes(bytes);
                buffer = writer.DetachBuffer();
            }
            using (var bitmap = SoftwareBitmap.CreateCopyFromBuffer(buffer, BitmapPixelFormat.Bgra8, w, h, BitmapAlphaMode.Ignore)) {
                var engine = OcrEngine.TryCreateFromUserProfileLanguages();
                if (engine == null) throw new Exception("Text recognition is unavailable");
                var task = engine.RecognizeAsync(bitmap);
                using (var done = new ManualResetEvent(false)) {
                    task.Completed = delegate { done.Set(); };
                    done.WaitOne();
                }
                var result = task.GetResults();
                var found = new List<string>();
                foreach (var line in result.Lines) {
                    foreach (var word in line.Words) {
                        var b = word.BoundingRect;
                        if (x >= b.Left && x < b.Right && y >= b.Top && y < b.Bottom) {
                            found.Add(line.Text);
                            break;
                        }
                    }
                }
                if (found.Count != 1) throw new Exception("Select the text of a single control");
                return new {labels=found, role="RemoteLabel", context=result.Text};
            }
        }
    }
}

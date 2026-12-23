using System;
using System.Collections;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

[assembly: AssemblyTitle("Muse")]
[assembly: AssemblyProduct("Muse")]
[assembly: AssemblyVersion("6.39.200.0")]
[assembly: AssemblyFileVersion("6.39.200.0")]
[assembly: AssemblyInformationalVersion("6.39.200.0+62bb51bf78ba")]

public static class Program
{
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr AddDllDirectory(string NewDirectory);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetDefaultDllDirectories(uint DirectoryFlags);

    [DllImport("Microsoft.WindowsAppRuntime.Bootstrap.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern int MddBootstrapInitialize2(
        uint majorMinorVersion,
        string versionTag,
        ulong minVersion,
        uint options);

    [DllImport("ncrypt.dll", CharSet = CharSet.Unicode)]
    private static extern int NCryptCreateProtectionDescriptor(string pwszDescriptorString, uint dwFlags, out IntPtr phDescriptor);

    [DllImport("ncrypt.dll")]
    private static extern int NCryptCloseProtectionDescriptor(IntPtr hDescriptor);

    [DllImport("user32.dll")]
    private static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
    private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll")]
    private static extern bool EnumChildWindows(IntPtr hWndParent, EnumWindowsProc lpEnumFunc, IntPtr lParam);

    [DllImport("user32.dll")]
    private static extern bool SetLayeredWindowAttributes(IntPtr hwnd, uint crKey, byte bAlpha, uint dwFlags);

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

    [DllImport("user32.dll")]
    private static extern bool IsWindowVisible(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern bool IsWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern IntPtr SetParent(IntPtr hWndChild, IntPtr hWndNewParent);

    [DllImport("user32.dll")]
    private static extern bool MoveWindow(IntPtr hWnd, int X, int Y, int nWidth, int nHeight, bool bRepaint);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetClassNameW(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);

    [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")]
    private static extern IntPtr GetWindowLongPtr(IntPtr hWnd, int nIndex);

    [DllImport("user32.dll", EntryPoint = "SetWindowLongPtrW")]
    private static extern IntPtr SetWindowLongPtr(IntPtr hWnd, int nIndex, IntPtr dwNewLong);

    [DllImport("user32.dll")]
    private static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);

    [DllImport("user32.dll")]
    private static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

    [DllImport("user32.dll")]
    private static extern bool SetForegroundWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    private static extern int GetSystemMetrics(int nIndex);

    [StructLayout(LayoutKind.Sequential)]
    private struct WINRECT { public int Left, Top, Right, Bottom; }

    [StructLayout(LayoutKind.Sequential)]
    private struct WINPOINT { public int X, Y; }

    [DllImport("user32.dll")]
    private static extern bool GetWindowRect(IntPtr hWnd, out WINRECT lpRect);

    [DllImport("user32.dll")]
    private static extern bool ClientToScreen(IntPtr hWnd, ref WINPOINT lpPoint);

    [DllImport("user32.dll")]
    private static extern bool IsIconic(IntPtr hWnd);

    private delegate void WinEventDelegate(
        IntPtr hWinEventHook, uint eventType, IntPtr hwnd,
        int idObject, int idChild, uint dwEventThread, uint dwmsEventTime);

    [DllImport("user32.dll")]
    private static extern IntPtr SetWinEventHook(
        uint eventMin, uint eventMax, IntPtr hmodWinEventProc,
        WinEventDelegate lpfnWinEventProc, uint idProcess, uint idThread, uint dwFlags);

    [DllImport("user32.dll")]
    private static extern bool UnhookWinEvent(IntPtr hWinEventHook);

    [StructLayout(LayoutKind.Sequential)]
    private struct WINMSG
    {
        public IntPtr hwnd;
        public uint message;
        public IntPtr wParam;
        public IntPtr lParam;
        public uint time;
        public WINPOINT pt;
    }

    [DllImport("user32.dll")]
    private static extern int GetMessageW(out WINMSG lpMsg, IntPtr hWnd, uint wMsgFilterMin, uint wMsgFilterMax);

    [DllImport("user32.dll")]
    private static extern bool PeekMessageW(out WINMSG lpMsg, IntPtr hWnd, uint wMsgFilterMin, uint wMsgFilterMax, uint wRemoveMsg);

    [DllImport("user32.dll")]
    private static extern bool TranslateMessage(ref WINMSG lpMsg);

    [DllImport("user32.dll")]
    private static extern IntPtr DispatchMessageW(ref WINMSG lpMsg);

    [DllImport("user32.dll")]
    private static extern bool PostThreadMessageW(uint idThread, uint Msg, IntPtr wParam, IntPtr lParam);

    [DllImport("kernel32.dll")]
    private static extern uint GetCurrentThreadId();

    [DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(IntPtr hwnd, int dwAttribute, ref int pvAttribute, int cbAttribute);

    [DllImport("dwmapi.dll")]
    private static extern int DwmGetWindowAttribute(IntPtr hwnd, int dwAttribute, out WINRECT pvAttribute, int cbAttribute);

    private static void ComputeDwmInvisibleFrameMargins(IntPtr hWnd, out int padL, out int padT, out int padR, out int padB)
    {
        padL = 0; padT = 0; padR = 0; padB = 0;
        WINRECT wr, er;
        if (GetWindowRect(hWnd, out wr) && DwmGetWindowAttribute(hWnd, 9 /* DWMWA_EXTENDED_FRAME_BOUNDS */, out er, Marshal.SizeOf(typeof(WINRECT))) == 0)
        {
            int dl = er.Left - wr.Left;
            int dt = er.Top - wr.Top;
            int dr = wr.Right - er.Right;
            int db = wr.Bottom - er.Bottom;
            if (dl >= 0 && dl <= 24) padL = dl;
            if (dt >= 0 && dt <= 24) padT = dt;
            if (dr >= 0 && dr <= 24) padR = dr;
            if (db >= 0 && db <= 24) padB = db;
        }
    }

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr LoadImageW(IntPtr hInst, string lpszName, uint uType, int cxDesired, int cyDesired, uint fuLoad);

    [DllImport("user32.dll")]
    private static extern IntPtr SendMessageW(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll")]
    private static extern IntPtr GetDC(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern int ReleaseDC(IntPtr hWnd, IntPtr hDC);

    [DllImport("user32.dll")]
    private static extern bool PrintWindow(IntPtr hwnd, IntPtr hdcBlt, uint nFlags);

    [DllImport("gdi32.dll")]
    private static extern IntPtr CreateCompatibleDC(IntPtr hdc);

    [DllImport("gdi32.dll")]
    private static extern IntPtr CreateCompatibleBitmap(IntPtr hdc, int cx, int cy);

    [DllImport("gdi32.dll")]
    private static extern IntPtr SelectObject(IntPtr hdc, IntPtr h);

    [DllImport("gdi32.dll")]
    private static extern bool DeleteObject(IntPtr ho);

    [DllImport("gdi32.dll")]
    private static extern bool DeleteDC(IntPtr hdc);

    [DllImport("gdi32.dll")]
    private static extern uint GetPixel(IntPtr hdc, int nXPos, int nYPos);

    [DllImport("ole32.dll")]
    private static extern int CreateStreamOnHGlobal(IntPtr hGlobal, bool fDeleteOnRelease, out System.Runtime.InteropServices.ComTypes.IStream ppstm);

    [StructLayout(LayoutKind.Sequential)]
    private struct GdiplusStartupInput
    {
        public uint GdiplusVersion;
        public IntPtr DebugEventCallback;
        public int SuppressBackgroundThread;
        public int SuppressExternalCodecs;
    }

    [DllImport("gdiplus.dll")]
    private static extern int GdiplusStartup(out IntPtr token, ref GdiplusStartupInput input, IntPtr output);

    [DllImport("gdiplus.dll")]
    private static extern int GdipCreateBitmapFromHBITMAP(IntPtr hbm, IntPtr hpal, out IntPtr bitmap);

    [DllImport("gdiplus.dll")]
    private static extern int GdipSaveImageToStream(IntPtr image, System.Runtime.InteropServices.ComTypes.IStream stream, ref Guid clsidEncoder, IntPtr encoderParams);

    [DllImport("gdiplus.dll")]
    private static extern int GdipDisposeImage(IntPtr image);

    private static IntPtr s_gdipToken = IntPtr.Zero;
    private static readonly object s_gdipLock = new object();

    private static void EnsureGdiPlusStarted()
    {
        if (s_gdipToken != IntPtr.Zero) return;
        lock (s_gdipLock)
        {
            if (s_gdipToken != IntPtr.Zero) return;
            GdiplusStartupInput inp = new GdiplusStartupInput { GdiplusVersion = 1 };
            IntPtr tok;
            if (GdiplusStartup(out tok, ref inp, IntPtr.Zero) == 0)
            {
                s_gdipToken = tok;
            }
        }
    }

    // Ultra-fast (~18ms) zero-dependency in-process window frame capture via PrintWindow(PW_RENDERFULLCONTENT = 2) + GDI+ IStream!
    // Works 100% reliably whether the Muse window is off-screen hidden (-20000,-20000), embedded, or desktop-visible!
    private static string CaptureWindowFrameJson(IntPtr hWnd, bool asPng)
    {
        if (hWnd == IntPtr.Zero || !IsWindow(hWnd))
        {
            return "{\"ok\":false,\"error\":\"MainWindow handle not ready\"}";
        }
        EnsureGdiPlusStarted();
        WINRECT wr;
        int w = s_lastTargetW > 320 ? s_lastTargetW : 1280;
        int h = s_lastTargetH > 240 ? s_lastTargetH : 760;
        if (GetWindowRect(hWnd, out wr) && (wr.Right - wr.Left) >= 240 && (wr.Bottom - wr.Top) >= 180)
        {
            w = wr.Right - wr.Left;
            h = wr.Bottom - wr.Top;
        }

        IntPtr hdcScreen = GetDC(IntPtr.Zero);
        IntPtr hdcMem = CreateCompatibleDC(hdcScreen);
        IntPtr hBmp = CreateCompatibleBitmap(hdcScreen, w, h);
        IntPtr hOld = SelectObject(hdcMem, hBmp);
        IntPtr gpBmp = IntPtr.Zero;
        System.Runtime.InteropServices.ComTypes.IStream stm = null;
        IntPtr pcb = Marshal.AllocHGlobal(8);
        try
        {
            PrintWindow(hWnd, hdcMem, 2 /* PW_RENDERFULLCONTENT */);
            SelectObject(hdcMem, hOld);
            hOld = IntPtr.Zero;

            int st1 = GdipCreateBitmapFromHBITMAP(hBmp, IntPtr.Zero, out gpBmp);
            if (st1 != 0 || gpBmp == IntPtr.Zero)
            {
                return "{\"ok\":false,\"error\":\"GdipCreateBitmapFromHBITMAP failed\"}";
            }
            if (CreateStreamOnHGlobal(IntPtr.Zero, true, out stm) != 0 || stm == null)
            {
                return "{\"ok\":false,\"error\":\"CreateStreamOnHGlobal failed\"}";
            }
            Guid encClsid = asPng
                ? new Guid("557cf406-1a04-11d3-9a73-0000f81ef32e") // image/png
                : new Guid("557cf401-1a04-11d3-9a73-0000f81ef32e"); // image/jpeg
            int st2 = GdipSaveImageToStream(gpBmp, stm, ref encClsid, IntPtr.Zero);
            if (st2 != 0)
            {
                return "{\"ok\":false,\"error\":\"GdipSaveImageToStream failed\"}";
            }
            System.Runtime.InteropServices.ComTypes.STATSTG stat;
            stm.Stat(out stat, 1);
            int len = (int)stat.cbSize;
            byte[] bytes = new byte[len];
            stm.Seek(0, 0, IntPtr.Zero);
            stm.Read(bytes, len, pcb);
            string mime = asPng ? "image/png" : "image/jpeg";
            string b64 = Convert.ToBase64String(bytes);
            return "{\"ok\":true,\"w\":" + w + ",\"h\":" + h + ",\"mime\":\"" + mime + "\",\"b64\":\"" + b64 + "\"}";
        }
        catch (Exception ex)
        {
            return "{\"ok\":false,\"error\":\"" + JsonEsc(ex.Message) + "\"}";
        }
        finally
        {
            Marshal.FreeHGlobal(pcb);
            if (stm != null) { try { Marshal.ReleaseComObject(stm); } catch { } }
            if (gpBmp != IntPtr.Zero) { try { GdipDisposeImage(gpBmp); } catch { } }
            if (hOld != IntPtr.Zero) { try { SelectObject(hdcMem, hOld); } catch { } }
            if (hBmp != IntPtr.Zero) { try { DeleteObject(hBmp); } catch { } }
            if (hdcMem != IntPtr.Zero) { try { DeleteDC(hdcMem); } catch { } }
            if (hdcScreen != IntPtr.Zero) { try { ReleaseDC(IntPtr.Zero, hdcScreen); } catch { } }
        }
    }

    [DllImport("user32.dll")]
    private static extern IntPtr SetProcessDpiAwarenessContext(IntPtr dpiContext);

    [DllImport("shcore.dll")]
    private static extern int SetProcessDpiAwareness(int value);

    [DllImport("user32.dll")]
    private static extern bool SetProcessDPIAware();

    private static void EnablePerMonitorDpiV2()
    {
        try { if (SetProcessDpiAwarenessContext(new IntPtr(-4)) != IntPtr.Zero) return; } catch { }
        try { if (SetProcessDpiAwareness(2) == 0) return; } catch { }
        try { SetProcessDPIAware(); } catch { }
    }

    private static IntPtr s_hIconBig = IntPtr.Zero;
    private static IntPtr s_hIconSmall = IntPtr.Zero;
    private static volatile bool s_notificationsSilenced = false;

    private static volatile bool s_desktopVisible = true;
    private static volatile string s_windowMode = "desktop";
    private static volatile bool s_embedChromelessApplied = false;
    private static volatile bool s_gpuCompositorWarmed = false;
    private static volatile bool s_embedSurfaceWarmed = false;
    private static volatile bool s_layeredCloakActive = false;
    private const long EX_CLOAK_MASK = 0x00080000L /* WS_EX_LAYERED */
                                     | 0x00000020L /* WS_EX_TRANSPARENT */
                                     | 0x00000080L /* WS_EX_TOOLWINDOW */
                                     | 0x08000000L /* WS_EX_NOACTIVATE */;
    private static volatile int s_lastTargetW = 1280;
    private static volatile int s_lastTargetH = 780;
    private static IntPtr s_cachedMainHwnd = IntPtr.Zero;
    private static IntPtr s_embeddedParent = IntPtr.Zero;
    private static volatile bool s_hasOwnerAnchor = false;
    private static volatile int s_relOwnerLeft = 0;
    private static volatile int s_relOwnerTop = 0;
    private static volatile int s_relOwnerDeltaW = 0;
    private static volatile int s_relOwnerDeltaH = 0;
    private static volatile uint s_followThreadId = 0;
    private static volatile int s_dragActiveUntilTick = 0;
    private static IntPtr s_hookedOwnerHwnd = IntPtr.Zero;
    private static readonly object s_followThreadLock = new object();
    private static readonly WinEventDelegate s_winEventDelegate = OnOwnerLocationWinEvent;

    private static void LockOwnerRelativeAnchor(IntPtr ownerHwnd, int adjX, int adjY, int adjW, int adjH)
    {
        WINRECT owr;
        if (ownerHwnd != IntPtr.Zero && IsWindow(ownerHwnd) && !IsIconic(ownerHwnd) && GetWindowRect(ownerHwnd, out owr))
        {
            int ow = owr.Right - owr.Left;
            int oh = owr.Bottom - owr.Top;
            if (ow >= 200 && oh >= 150)
            {
                s_relOwnerLeft = adjX - owr.Left;
                s_relOwnerTop = adjY - owr.Top;
                s_relOwnerDeltaW = ow - adjW;
                s_relOwnerDeltaH = oh - adjH;
                s_hasOwnerAnchor = true;
            }
        }
    }

    private static bool SyncChildToOwnerImmediate()
    {
        IntPtr owner = s_embeddedParent;
        if (owner == IntPtr.Zero || s_windowMode != "embedded" || !s_hasOwnerAnchor || s_layeredCloakActive) return false;
        IntPtr child = s_cachedMainHwnd;
        if (child == IntPtr.Zero || !IsWindow(child) || IsIconic(owner)) return false;

        WINRECT owr;
        if (!GetWindowRect(owner, out owr)) return false;
        int ow = owr.Right - owr.Left;
        int oh = owr.Bottom - owr.Top;
        if (ow < 200 || oh < 150) return false;

        int targetX = owr.Left + s_relOwnerLeft;
        int targetY = owr.Top + s_relOwnerTop;
        int targetW = Math.Max(200, ow - s_relOwnerDeltaW);
        int targetH = Math.Max(160, oh - s_relOwnerDeltaH);

        WINRECT cwr;
        if (GetWindowRect(child, out cwr))
        {
            int cw = cwr.Right - cwr.Left;
            int ch = cwr.Bottom - cwr.Top;
            bool sameSize = Math.Abs(cw - targetW) <= 1 && Math.Abs(ch - targetH) <= 1;
            bool samePos = Math.Abs(cwr.Left - targetX) <= 1 && Math.Abs(cwr.Top - targetY) <= 1;
            if (!samePos || !sameSize)
            {
                if (sameSize)
                {
                    // Pure window drag: <0.05ms synchronous DWM rigid-body move in the exact same frame!
                    SetWindowPos(child, IntPtr.Zero, targetX, targetY, 0, 0, 0x0001 | 0x0004 | 0x0010 | 0x0200);
                }
                else
                {
                    // Live border resize: async resize+move so we never block on WinUI 3 UI thread WM_SIZE!
                    SetWindowPos(child, IntPtr.Zero, targetX, targetY, targetW, targetH, 0x0004 | 0x0010 | 0x0200 | 0x4000);
                }
                return true;
            }
        }
        return false;
    }

    private static void OnOwnerLocationWinEvent(
        IntPtr hWinEventHook, uint eventType, IntPtr hwnd,
        int idObject, int idChild, uint dwEventThread, uint dwmsEventTime)
    {
        if (idObject != 0 /* OBJID_WINDOW */ && eventType == 0x800B) return;
        IntPtr owner = s_embeddedParent;
        if (owner == IntPtr.Zero || (hwnd != owner && eventType == 0x800B)) return;
        s_dragActiveUntilTick = unchecked(Environment.TickCount + 220);
        SyncChildToOwnerImmediate();
    }

    private static void EnsureOwnerFollowHook(IntPtr ownerHwnd)
    {
        if (s_followThreadId == 0)
        {
            lock (s_followThreadLock)
            {
                if (s_followThreadId == 0)
                {
                    ManualResetEvent readyEv = new ManualResetEvent(false);
                    Thread ft = new Thread(() =>
                    {
                        WINMSG initMsg;
                        s_followThreadId = GetCurrentThreadId();
                        PostThreadMessageW(s_followThreadId, 0x8000, IntPtr.Zero, IntPtr.Zero);
                        GetMessageW(out initMsg, IntPtr.Zero, 0, 0);
                        readyEv.Set();

                        IntPtr activeHookLoc = IntPtr.Zero;
                        IntPtr activeHookMove = IntPtr.Zero;
                        IntPtr boundOwner = IntPtr.Zero;
                        WINMSG msg;

                        Action<WINMSG> handleMsg = (WINMSG m) =>
                        {
                            if (m.message == 0x8001 /* Rebind owner hook */)
                            {
                                IntPtr reqOwner = m.wParam;
                                if (reqOwner != boundOwner)
                                {
                                    if (activeHookLoc != IntPtr.Zero) { try { UnhookWinEvent(activeHookLoc); } catch { } activeHookLoc = IntPtr.Zero; }
                                    if (activeHookMove != IntPtr.Zero) { try { UnhookWinEvent(activeHookMove); } catch { } activeHookMove = IntPtr.Zero; }
                                    boundOwner = reqOwner;
                                    if (boundOwner != IntPtr.Zero && IsWindow(boundOwner))
                                    {
                                        uint ownerPid;
                                        GetWindowThreadProcessId(boundOwner, out ownerPid);
                                        if (ownerPid != 0)
                                        {
                                            activeHookLoc = SetWinEventHook(
                                                0x800B /* EVENT_OBJECT_LOCATIONCHANGE */, 0x800B,
                                                IntPtr.Zero, s_winEventDelegate, ownerPid, 0, 0x0000 | 0x0002);
                                            activeHookMove = SetWinEventHook(
                                                0x000A /* EVENT_SYSTEM_MOVESIZESTART */, 0x000B /* EVENT_SYSTEM_MOVESIZEEND */,
                                                IntPtr.Zero, s_winEventDelegate, ownerPid, 0, 0x0000 | 0x0002);
                                        }
                                    }
                                }
                                return;
                            }
                            TranslateMessage(ref m);
                            DispatchMessageW(ref m);
                        };

                        while (true)
                        {
                            if (unchecked(s_dragActiveUntilTick - Environment.TickCount) > 0)
                            {
                                while (PeekMessageW(out msg, IntPtr.Zero, 0, 0, 1 /* PM_REMOVE */))
                                {
                                    if (msg.message == 0x0012 /* WM_QUIT */) return;
                                    handleMsg(msg);
                                }
                                if (SyncChildToOwnerImmediate())
                                {
                                    s_dragActiveUntilTick = unchecked(Environment.TickCount + 220);
                                }
                                Thread.Sleep(1);
                            }
                            else
                            {
                                int gr = GetMessageW(out msg, IntPtr.Zero, 0, 0);
                                if (gr <= 0) break;
                                handleMsg(msg);
                            }
                        }
                    });
                    ft.IsBackground = true;
                    ft.Priority = ThreadPriority.Highest;
                    ft.Start();
                    readyEv.WaitOne(1500);
                }
            }
        }
        if (s_followThreadId != 0 && s_hookedOwnerHwnd != ownerHwnd)
        {
            s_hookedOwnerHwnd = ownerHwnd;
            PostThreadMessageW(s_followThreadId, 0x8001, ownerHwnd, IntPtr.Zero);
        }
    }

    // Zero-UI-Blocking volatile snapshot cache for <0.02ms /status queries
    private static volatile bool s_snapReady = false;
    private static volatile bool s_snapLoggedIn = false;
    private static volatile bool s_snapCanUseApp = false;
    private static volatile bool s_snapEmbedShows = false;
    private static volatile bool s_snapFirstRun = false;
    private static volatile string s_snapUserId = "";
    private static volatile bool s_snapHasFlow = false;
    private static volatile string s_snapFlowStep = "";
    private static volatile bool s_snapIsSubmitting = false;
    private static volatile string s_snapErrMsg = "";
    private static volatile string s_snapContactText = "";
    private static volatile string s_lastManualEmail = "";
    private static volatile bool s_snapShowsUsePwd = false;
    private static int s_uiPollInFlight = 0;

    private static long s_cachedBinTicks = -1;
    private static long s_cachedBinLen = -1;
    private static bool s_cachedDiskVerified = false;

    private static IntPtr ResolveTrueMainWindowHwnd(object mainWin)
    {
        if (s_cachedMainHwnd != IntPtr.Zero && IsWindow(s_cachedMainHwnd))
        {
            WINRECT cr;
            if (GetWindowRect(s_cachedMainHwnd, out cr) && (cr.Right - cr.Left) >= 200 && (cr.Bottom - cr.Top) >= 150)
            {
                return s_cachedMainHwnd;
            }
            s_cachedMainHwnd = IntPtr.Zero;
        }
        if (mainWin != null)
        {
            try
            {
                object appWin = GetProp(mainWin, "AppWindow");
                object winId = GetProp(appWin, "Id");
                if (winId != null)
                {
                    object rawVal = GetProp(winId, "Value") ?? GetFld(winId, winId.GetType(), "Value");
                    if (rawVal != null)
                    {
                        ulong uv = Convert.ToUInt64(rawVal);
                        if (uv != 0)
                        {
                            IntPtr hw = new IntPtr(unchecked((long)uv));
                            if (IsWindow(hw))
                            {
                                s_cachedMainHwnd = hw;
                                return hw;
                            }
                        }
                    }
                }
            }
            catch { }
        }
        return FindOwnMainWindow();
    }

    private static IntPtr FindOwnMainWindow()
    {
        if (s_cachedMainHwnd != IntPtr.Zero && IsWindow(s_cachedMainHwnd))
        {
            WINRECT cr;
            if (GetWindowRect(s_cachedMainHwnd, out cr) && (cr.Right - cr.Left) >= 200 && (cr.Bottom - cr.Top) >= 150)
            {
                return s_cachedMainHwnd;
            }
            s_cachedMainHwnd = IntPtr.Zero;
        }
        uint myPid = (uint)System.Diagnostics.Process.GetCurrentProcess().Id;
        IntPtr found = IntPtr.Zero;
        EnumWindows((hWnd, lParam) =>
        {
            uint pid;
            GetWindowThreadProcessId(hWnd, out pid);
            if (pid != myPid) return true;
            StringBuilder cls = new StringBuilder(128);
            GetClassNameW(hWnd, cls, 128);
            string cn = cls.ToString();
            if (cn.IndexOf("WinUIDesktopWin32WindowClass", StringComparison.OrdinalIgnoreCase) >= 0)
            {
                // Skip 128x72 hidden DictationWindow auxiliary bar! Only match real MainWindow (>= 240x180).
                WINRECT wr;
                if (GetWindowRect(hWnd, out wr) && (wr.Right - wr.Left) >= 240 && (wr.Bottom - wr.Top) >= 180)
                {
                    found = hWnd;
                    return false;
                }
            }
            return true;
        }, IntPtr.Zero);
        if (found != IntPtr.Zero) s_cachedMainHwnd = found;
        return found;
    }

    private static void DetachFromOwnerIfNeeded(IntPtr hWnd)
    {
        s_hasOwnerAnchor = false;
        if (s_embeddedParent != IntPtr.Zero)
        {
            if (hWnd != IntPtr.Zero && IsWindow(hWnd))
            {
                SetWindowLongPtr(hWnd, -8 /* GWLP_HWNDPARENT */, IntPtr.Zero);
            }
            s_embeddedParent = IntPtr.Zero;
        }
        if (s_followThreadId != 0 && s_hookedOwnerHwnd != IntPtr.Zero)
        {
            s_hookedOwnerHwnd = IntPtr.Zero;
            PostThreadMessageW(s_followThreadId, 0x8001, IntPtr.Zero, IntPtr.Zero);
        }
    }

    private static void EnsureWindowBrandIcon(IntPtr hWnd)
    {
        if (hWnd == IntPtr.Zero) return;
        try
        {
            string icoFile = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "cockpit.ico");
            if (File.Exists(icoFile))
            {
                if (s_hIconSmall == IntPtr.Zero) s_hIconSmall = LoadImageW(IntPtr.Zero, icoFile, 1 /* IMAGE_ICON */, 16, 16, 0x0010 /* LR_LOADFROMFILE */);
                if (s_hIconBig == IntPtr.Zero) s_hIconBig = LoadImageW(IntPtr.Zero, icoFile, 1 /* IMAGE_ICON */, 32, 32, 0x0010 /* LR_LOADFROMFILE */);
                if (s_hIconSmall != IntPtr.Zero) SendMessageW(hWnd, 0x0080 /* WM_SETICON */, IntPtr.Zero, s_hIconSmall);
                if (s_hIconBig != IntPtr.Zero) SendMessageW(hWnd, 0x0080 /* WM_SETICON */, new IntPtr(1), s_hIconBig);
            }
        }
        catch { }
    }

    // Silences bottom-right Windows Toast notifications ONLY inside this Muse Cockpit managed Muse.Host process!
    // Never touches Windows registry or user's standalone official Muse app!
    private static void SilenceInProcessNotifications(object appInst, object mainWin)
    {
        if (s_notificationsSilenced || appInst == null) return;
        try
        {
            Type appType = appInst.GetType();
            object notifier = GetFld(appInst, appType, "_notifier");
            if (notifier != null)
            {
                try { CallMethod(notifier, "Unregister"); } catch { }
                FieldInfo fm = notifier.GetType().GetField("_manager", BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic);
                if (fm != null) fm.SetValue(notifier, null);
            }
            if (mainWin != null)
            {
                Type mwType = mainWin.GetType();
                FieldInfo fShowNotif = mwType.GetField("<ShowNotification>k__BackingField", BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.Public);
                if (fShowNotif != null) fShowNotif.SetValue(mainWin, (Action<string, string, string>)((a, b, c) => { }));
                FieldInfo fShowSign = mwType.GetField("<ShowSignInNotification>k__BackingField", BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.Public);
                if (fShowSign != null) fShowSign.SetValue(mainWin, (Action)(() => { }));
            }
            s_notificationsSilenced = true;
        }
        catch { }
    }

    // Must ONLY be called on the WinUI 3 DispatcherQueue UI thread!
    private static void EnableLayeredCloakUi(IntPtr hWnd)
    {
        if (hWnd == IntPtr.Zero || !IsWindow(hWnd)) return;
        try
        {
            long ex = GetWindowLongPtr(hWnd, -20 /* GWL_EXSTYLE */).ToInt64();
            if (!s_layeredCloakActive || (ex & 0x00080000L) == 0)
            {
                SetWindowLongPtr(hWnd, -20, new IntPtr(ex | EX_CLOAK_MASK));
            }
            // Keep alpha=2 (<1% sub-perceptual at HWND_BOTTOM + click-through) until WebView2 DirectComposition commits its first real UI frame,
            // because alpha=0 from birth causes Chromium NativeWindowOcclusionTrackerWin to suspend first-frame swapchain creation!
            byte targetAlpha = s_gpuCompositorWarmed ? (byte)0 : (byte)2;
            SetLayeredWindowAttributes(hWnd, 0, targetAlpha, 2 /* LWA_ALPHA */);
            if (!s_gpuCompositorWarmed)
            {
                SendMessageW(hWnd, 0x0006 /* WM_ACTIVATE */, new IntPtr(1 /* WA_ACTIVE */), IntPtr.Zero);
            }
            s_layeredCloakActive = true;
            s_embedSurfaceWarmed = false;
        }
        catch { }
    }

    // Must ONLY be called on the WinUI 3 DispatcherQueue UI thread!
    private static void DisableLayeredCloakUi(IntPtr hWnd)
    {
        if (hWnd == IntPtr.Zero || !IsWindow(hWnd)) return;
        try
        {
            long ex = GetWindowLongPtr(hWnd, -20 /* GWL_EXSTYLE */).ToInt64();
            if (s_layeredCloakActive || (ex & EX_CLOAK_MASK) != 0)
            {
                try { SetLayeredWindowAttributes(hWnd, 0, 255, 2 /* LWA_ALPHA */); } catch { }
                long cleanEx = ex & ~EX_CLOAK_MASK;
                SetWindowLongPtr(hWnd, -20, new IntPtr(cleanEx));
                SetWindowPos(hWnd, IntPtr.Zero, 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0004 | 0x0010 | 0x0020 /* SWP_FRAMECHANGED */);
                s_layeredCloakActive = false;
            }
        }
        catch { }
    }

    private static bool HasWebViewD3DChild(IntPtr hWnd)
    {
        if (hWnd == IntPtr.Zero || !IsWindow(hWnd)) return false;
        bool found = false;
        EnumChildWindows(hWnd, (child, lParam) =>
        {
            StringBuilder cls = new StringBuilder(64);
            GetClassNameW(child, cls, 64);
            string cn = cls.ToString();
            if (string.Equals(cn, "Intermediate D3D Window", StringComparison.Ordinal) ||
                cn.IndexOf("DesktopChildSiteBridge", StringComparison.OrdinalIgnoreCase) >= 0)
            {
                WINRECT r;
                if (GetWindowRect(child, out r) && (r.Right - r.Left) >= 200 && (r.Bottom - r.Top) >= 150)
                {
                    found = true;
                    return false;
                }
            }
            return true;
        }, IntPtr.Zero);
        return found;
    }

    private static bool ProbeGpuFirstFrameReady(IntPtr hWnd)
    {
        if (s_gpuCompositorWarmed) return true;
        if (!HasWebViewD3DChild(hWnd)) return false;

        WINRECT wr;
        int w = s_lastTargetW > 320 ? s_lastTargetW : 1280;
        int h = s_lastTargetH > 240 ? s_lastTargetH : 780;
        if (GetWindowRect(hWnd, out wr) && (wr.Right - wr.Left) >= 240 && (wr.Bottom - wr.Top) >= 180)
        {
            w = wr.Right - wr.Left;
            h = wr.Bottom - wr.Top;
        }

        IntPtr hdcScreen = GetDC(IntPtr.Zero);
        IntPtr hdcMem = CreateCompatibleDC(hdcScreen);
        IntPtr hBmp = CreateCompatibleBitmap(hdcScreen, w, h);
        IntPtr hOld = SelectObject(hdcMem, hBmp);
        try
        {
            if (!PrintWindow(hWnd, hdcMem, 2 /* PW_RENDERFULLCONTENT */)) return false;
            int minSum = int.MaxValue;
            int maxSum = 0;
            int brightHits = 0;
            for (int gy = 1; gy <= 6; gy++)
            {
                int py = (h * (10 + gy * 11)) / 100;
                for (int gx = 1; gx <= 6; gx++)
                {
                    int px = (w * (10 + gx * 11)) / 100;
                    uint c = GetPixel(hdcMem, px, py);
                    if (c != 0xFFFFFFFF)
                    {
                        int r = (int)(c & 0xFF);
                        int g = (int)((c >> 8) & 0xFF);
                        int b = (int)((c >> 16) & 0xFF);
                        int sum = r + g + b;
                        if (sum < minSum) minSum = sum;
                        if (sum > maxSum) maxSum = sum;
                        // Unrendered WinUI backdrop is uniform #171717 (sum = 69); require real UI contrast or bright text/controls!
                        if (sum > 110) brightHits++;
                    }
                }
            }
            if (brightHits >= 1 || (maxSum > minSum && (maxSum - minSum) >= 36))
            {
                s_gpuCompositorWarmed = true;
                return true;
            }
            return false;
        }
        catch
        {
            return false;
        }
        finally
        {
            if (hOld != IntPtr.Zero) { try { SelectObject(hdcMem, hOld); } catch { } }
            if (hBmp != IntPtr.Zero) { try { DeleteObject(hBmp); } catch { } }
            if (hdcMem != IntPtr.Zero) { try { DeleteDC(hdcMem); } catch { } }
            if (hdcScreen != IntPtr.Zero) { try { ReleaseDC(IntPtr.Zero, hdcScreen); } catch { } }
        }
    }

    // Must ONLY be called on the WinUI 3 DispatcherQueue UI thread!
    private static void EnsureChromelessStyleUi(object mainWin, IntPtr hWnd)
    {
        if (s_embedChromelessApplied) return;
        object appWin = GetProp(mainWin, "AppWindow");
        if (appWin != null)
        {
            try { SetProp(appWin, "IsShownInSwitchers", false); } catch { }
            object pres = GetProp(appWin, "Presenter");
            if (pres != null)
            {
                try { CallMethod(pres, "SetBorderAndTitleBar", true, false); } catch { }
                try
                {
                    SetProp(pres, "IsResizable", false);
                    SetProp(pres, "IsMaximizable", false);
                    SetProp(pres, "IsMinimizable", false);
                }
                catch { }
            }
        }
        try
        {
            int disableTransitions = 1; // DWMWA_TRANSITIONS_FORCEDISABLED = 3
            DwmSetWindowAttribute(hWnd, 3, ref disableTransitions, 4);
            int cornerSquare = 1; // DWMWCP_DONOTROUND
            DwmSetWindowAttribute(hWnd, 33, ref cornerSquare, 4);
            int borderNone = unchecked((int)0xFFFFFFFE); // DWMWA_COLOR_NONE
            int hr = DwmSetWindowAttribute(hWnd, 34, ref borderNone, 4);
            if (hr != 0)
            {
                int darkMatch = 0x00241C18;
                DwmSetWindowAttribute(hWnd, 34, ref darkMatch, 4);
            }
        }
        catch { }
        s_embedChromelessApplied = true;
    }

    // Must ONLY be called on the WinUI 3 DispatcherQueue UI thread!
    private static void ApplyBackgroundHiddenUi(object mainWin, int w, int h)
    {
        IntPtr hWnd = ResolveTrueMainWindowHwnd(mainWin);
        if (hWnd == IntPtr.Zero) return;
        EnsureWindowBrandIcon(hWnd);
        DetachFromOwnerIfNeeded(hWnd);

        object appWin = GetProp(mainWin, "AppWindow");
        if (appWin != null)
        {
            try { SetProp(appWin, "IsShownInSwitchers", false); } catch { }
        }

        WINRECT cur;
        if (!GetWindowRect(hWnd, out cur) || cur.Left < -2000 || (cur.Right - cur.Left) < 300)
        {
            int tw = Math.Max(320, w);
            int th = Math.Max(240, h);
            SetWindowPos(hWnd, new IntPtr(1) /* HWND_BOTTOM */, 80, 80, tw, th, 0x0010);
            s_lastTargetW = tw;
            s_lastTargetH = th;
        }

        // Permanently use pixel-invisible alpha=0 + click-through + HWND_BOTTOM cloak instead of SW_HIDE (0)!
        // Proven physical law: SW_HIDE triggers WebView2 occlusion surface eviction (turning /frame into 9KB black
        // and causing a 600-900ms black box upon next reveal), whereas alpha=0 cloak keeps the D3D swapchain 100%
        // hot & alive (0ms instant reveal, >100KB live /frame, 0px desktop visibility, 100% mouse click-through)!
        EnableLayeredCloakUi(hWnd);
        EnsureChromelessStyleUi(mainWin, hWnd);
        SetWindowPos(hWnd, new IntPtr(1) /* HWND_BOTTOM */, 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010);
        if (!IsWindowVisible(hWnd))
        {
            ShowWindow(hWnd, 4 /* SW_SHOWNOACTIVATE */);
        }
        s_desktopVisible = false;
        s_windowMode = "hidden";
    }

    private static void ResolveEmbedScreenCoords(IntPtr ownerHwnd, int x, int y, bool isRelative, out int screenX, out int screenY)
    {
        if (isRelative && ownerHwnd != IntPtr.Zero && IsWindow(ownerHwnd))
        {
            WINPOINT pt = new WINPOINT { X = 0, Y = 0 };
            if (ClientToScreen(ownerHwnd, ref pt))
            {
                screenX = pt.X + x;
                screenY = pt.Y + y;
                return;
            }
        }
        screenX = x;
        screenY = y;
    }

    // Must ONLY be called on the WinUI 3 DispatcherQueue UI thread when transitioning into embedded mode!
    private static void ApplyEmbedIntoParentUi(object mainWin, IntPtr ownerHwnd, int x, int y, int w, int h, bool isRelative)
    {
        IntPtr hWnd = ResolveTrueMainWindowHwnd(mainWin);
        if (hWnd == IntPtr.Zero || ownerHwnd == IntPtr.Zero || !IsWindow(ownerHwnd)) return;
        EnsureWindowBrandIcon(hWnd);

        // 1. Auto-dismiss FirstRun overlay & silence notifications for ALL instances (#1, #2, #N)!
        try
        {
            Type appType = s_rootAsm != null ? s_rootAsm.GetType("Muse.App", false) : null;
            object appInst = appType != null ? GetFld(null, appType, "<Instance>k__BackingField") : null;
            SilenceInProcessNotifications(appInst, mainWin);
            if (appInst != null) CallMethod(appInst, "ForgetFirstRun");
            FieldInfo fFrAct = mainWin.GetType().GetField("_firstRunActive", BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.Public);
            if (fFrAct != null) fFrAct.SetValue(mainWin, false);
            object fr = GetFld(mainWin, mainWin.GetType(), "FirstRun");
            if (fr != null) SetProp(fr, "Visibility", 1);
            s_snapFirstRun = false;
        }
        catch { }

        int sx, sy;
        ResolveEmbedScreenCoords(ownerHwnd, x, y, isRelative, out sx, out sy);
        int tw = Math.Max(200, w);
        int th = Math.Max(160, h);

        bool wasVisible = IsWindowVisible(hWnd);
        WINRECT curWr;
        bool hasCurRect = GetWindowRect(hWnd, out curWr);

        // Fast steady-state check: if already visible (and NOT cloaked), surface warmed, chromeless, and within 1px of target bounds, just ensure Z-order above owner with 0 resize!
        if (wasVisible && !s_layeredCloakActive && s_embedSurfaceWarmed && s_embedChromelessApplied && hasCurRect)
        {
            int pL0, pT0, pR0, pB0;
            ComputeDwmInvisibleFrameMargins(hWnd, out pL0, out pT0, out pR0, out pB0);
            int aX0 = sx - pL0, aY0 = sy - pT0, aW0 = tw + pL0 + pR0, aH0 = th + pT0 + pB0;
            int cW0 = curWr.Right - curWr.Left, cH0 = curWr.Bottom - curWr.Top;
            if (Math.Abs(curWr.Left - aX0) <= 1 && Math.Abs(curWr.Top - aY0) <= 1 &&
                Math.Abs(cW0 - aW0) <= 1 && Math.Abs(cH0 - aH0) <= 1)
            {
                if (s_embeddedParent != ownerHwnd)
                {
                    SetWindowLongPtr(hWnd, -8 /* GWLP_HWNDPARENT */, ownerHwnd);
                    s_embeddedParent = ownerHwnd;
                }
                LockOwnerRelativeAnchor(ownerHwnd, aX0, aY0, aW0, aH0);
                EnsureOwnerFollowHook(ownerHwnd);
                SetWindowPos(hWnd, new IntPtr(-1) /* HWND_TOPMOST */, 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010);
                SetWindowPos(hWnd, new IntPtr(-2) /* HWND_NOTOPMOST */, 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010);
                s_lastTargetW = tw;
                s_lastTargetH = th;
                s_desktopVisible = false;
                s_windowMode = "embedded";
                return;
            }
        }

        // Apply one-time chromeless DWM style while invisible (either SW_HIDE or alpha=0 cloak) so user sees ZERO frame/size transition!
        if (!s_embedChromelessApplied)
        {
            if (wasVisible && !s_layeredCloakActive)
            {
                EnableLayeredCloakUi(hWnd);
            }
            SetWindowPos(hWnd, IntPtr.Zero, sx, sy, tw, th, 0x0004 | 0x0010);
            EnsureChromelessStyleUi(mainWin, hWnd);
            hasCurRect = GetWindowRect(hWnd, out curWr);
        }

        int padL, padT, padR, padB;
        ComputeDwmInvisibleFrameMargins(hWnd, out padL, out padT, out padR, out padB);
        int adjX = sx - padL;
        int adjY = sy - padT;
        int adjW = tw + padL + padR;
        int adjH = th + padT + padB;

        int curW = hasCurRect ? (curWr.Right - curWr.Left) : 0;
        int curH = hasCurRect ? (curWr.Bottom - curWr.Top) : 0;
        bool sameSize = Math.Abs(curW - adjW) <= 1 && Math.Abs(curH - adjH) <= 1;
        bool samePos = hasCurRect && Math.Abs(curWr.Left - adjX) <= 1 && Math.Abs(curWr.Top - adjY) <= 1;

        // Position & size while STILL invisible (hidden or alpha=0 cloaked) so zero resize animation ever appears on screen!
        if (!samePos || !sameSize)
        {
            if (sameSize)
            {
                SetWindowPos(hWnd, IntPtr.Zero, adjX, adjY, 0, 0, 0x0001 | 0x0004 | 0x0010);
            }
            else
            {
                SetWindowPos(hWnd, IntPtr.Zero, adjX, adjY, adjW, adjH, 0x0004 | 0x0010);
            }
        }

        if (s_embeddedParent != ownerHwnd)
        {
            SetWindowLongPtr(hWnd, -8 /* GWLP_HWNDPARENT */, ownerHwnd);
            s_embeddedParent = ownerHwnd;
        }
        LockOwnerRelativeAnchor(ownerHwnd, adjX, adjY, adjW, adjH);
        EnsureOwnerFollowHook(ownerHwnd);

        // Reveal in-place at exact final size: uncloak if alpha-cloaked, fire zero-popup SW_SHOW + WM_ACTIVATE + 65ms cross-frame 1px layout pulse so WinUI 3 WebView2 DirectComposition commits full-size surface & wakes VM!
        bool wasCloaked = s_layeredCloakActive;
        DisableLayeredCloakUi(hWnd);
        if (wasCloaked || !s_embedSurfaceWarmed)
        {
            IntPtr prevFg = GetForegroundWindow();
            ShowWindow(hWnd, 5 /* SW_SHOW */);
            SendMessageW(hWnd, 0x0006 /* WM_ACTIVATE */, new IntPtr(1 /* WA_ACTIVE */), IntPtr.Zero);
            SetWindowPos(hWnd, IntPtr.Zero, adjX, adjY, adjW + 1, adjH, 0x0004 | 0x0020);
            if (prevFg != IntPtr.Zero && prevFg != hWnd && IsWindow(prevFg))
            {
                SetForegroundWindow(prevFg);
            }
            s_embedSurfaceWarmed = true;
            IntPtr capturedHw = hWnd;
            int cX = adjX, cY = adjY, cW = adjW, cH = adjH;
            ThreadPool.QueueUserWorkItem(_ =>
            {
                Thread.Sleep(65);
                if (s_windowMode == "embedded" && IsWindow(capturedHw))
                {
                    SetWindowPos(capturedHw, IntPtr.Zero, cX, cY, cW, cH, 0x0004 | 0x0010 | 0x0020);
                }
            });
        }
        else if (!IsWindowVisible(hWnd))
        {
            ShowWindow(hWnd, 4 /* SW_SHOWNOACTIVATE */);
        }
        SetWindowPos(hWnd, new IntPtr(-1) /* HWND_TOPMOST */, 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010);
        SetWindowPos(hWnd, new IntPtr(-2) /* HWND_NOTOPMOST */, 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010);

        s_lastTargetW = tw;
        s_lastTargetH = th;
        s_desktopVisible = false;
        s_windowMode = "embedded";
    }

    // Must ONLY be called on the WinUI 3 DispatcherQueue UI thread!
    private static void ApplyDesktopShowUi(object mainWin, int w, int h, bool topMostPulse)
    {
        IntPtr hWnd = ResolveTrueMainWindowHwnd(mainWin);
        if (hWnd == IntPtr.Zero) return;
        EnsureWindowBrandIcon(hWnd);
        DetachFromOwnerIfNeeded(hWnd);
        DisableLayeredCloakUi(hWnd);
        s_embedChromelessApplied = false;

        object appWin = GetProp(mainWin, "AppWindow");
        if (appWin != null)
        {
            object pres = GetProp(appWin, "Presenter");
            if (pres != null)
            {
                try
                {
                    SetProp(pres, "IsResizable", true);
                    SetProp(pres, "IsMaximizable", true);
                    SetProp(pres, "IsMinimizable", true);
                }
                catch { }
                try { CallMethod(pres, "SetBorderAndTitleBar", true, true); } catch { }
            }
            try { SetProp(appWin, "IsShownInSwitchers", true); } catch { }
        }

        try
        {
            int cornerRound = 2; // DWMWCP_ROUND
            DwmSetWindowAttribute(hWnd, 33, ref cornerRound, 4);
            int borderDefault = unchecked((int)0xFFFFFFFF); // DWMWA_COLOR_DEFAULT
            DwmSetWindowAttribute(hWnd, 34, ref borderDefault, 4);
        }
        catch { }

        int tw = Math.Max(480, w);
        int th = Math.Max(400, h);
        int sw = GetSystemMetrics(0);
        int sh = GetSystemMetrics(1);
        int cx = Math.Max(40, (sw - tw) / 2);
        int cy = Math.Max(30, (sh - th) / 2);
        SetWindowPos(hWnd, IntPtr.Zero, cx, cy, tw, th, 0x0040);
        ShowWindow(hWnd, 9);
        if (topMostPulse)
        {
            SetWindowPos(hWnd, new IntPtr(-1) /* HWND_TOPMOST */, 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0040);
            SetWindowPos(hWnd, new IntPtr(-2) /* HWND_NOTOPMOST */, 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0040);
        }
        SetForegroundWindow(hWnd);
        s_lastTargetW = tw;
        s_lastTargetH = th;
        s_desktopVisible = true;
        s_windowMode = "desktop";
    }

    [DllImport("ncrypt.dll")]
    private static extern int NCryptProtectSecret(
        IntPtr hDescriptor,
        uint dwFlags,
        byte[] pbData,
        uint cbData,
        IntPtr pMemPara,
        IntPtr hWnd,
        out IntPtr ppbProtectedBlob,
        out uint pcbProtectedBlob);

    [DllImport("ncrypt.dll", CharSet = CharSet.Unicode)]
    private static extern int NCryptUnprotectSecret(
        out IntPtr phDescriptor,
        uint dwFlags,
        byte[] pbProtectedBlob,
        uint cbProtectedBlob,
        IntPtr pMemPara,
        IntPtr hWnd,
        out IntPtr ppbData,
        out uint pcbData);

    [DllImport("kernel32.dll")]
    private static extern IntPtr LocalFree(IntPtr hMem);

    private static string UnprotectLocalUserUtf8(byte[] blob)
    {
        if (blob == null || blob.Length == 0) return null;
        IntPtr hDesc = IntPtr.Zero;
        IntPtr pbOut = IntPtr.Zero;
        uint cbOut = 0;
        int hr = NCryptUnprotectSecret(out hDesc, 0x40, blob, (uint)blob.Length, IntPtr.Zero, IntPtr.Zero, out pbOut, out cbOut);
        if (hr != 0)
        {
            hr = NCryptUnprotectSecret(out hDesc, 0, blob, (uint)blob.Length, IntPtr.Zero, IntPtr.Zero, out pbOut, out cbOut);
        }
        if (hr != 0) return null;
        try
        {
            byte[] plain = new byte[cbOut];
            if (cbOut > 0) Marshal.Copy(pbOut, plain, 0, (int)cbOut);
            return Encoding.UTF8.GetString(plain);
        }
        finally
        {
            if (pbOut != IntPtr.Zero) LocalFree(pbOut);
            if (hDesc != IntPtr.Zero) NCryptCloseProtectionDescriptor(hDesc);
        }
    }

    private static bool ExtractNonEmptyJsonStringField(string json, string key)
    {
        if (string.IsNullOrEmpty(json)) return false;
        string needle = "\"" + key + "\"";
        int idx = json.IndexOf(needle, StringComparison.Ordinal);
        if (idx < 0) return false;
        int colon = json.IndexOf(':', idx + needle.Length);
        if (colon < 0) return false;
        int p = colon + 1;
        while (p < json.Length && char.IsWhiteSpace(json[p])) p++;
        if (p >= json.Length || json[p] != '"') return false;
        int q = p + 1;
        while (q < json.Length)
        {
            if (json[q] == '\\') { q += 2; continue; }
            if (json[q] == '"') break;
            q++;
        }
        return (q - (p + 1)) >= 12;
    }

    private static bool VerifyPersistedAuthDirCached(string dir)
    {
        try
        {
            if (string.IsNullOrEmpty(dir)) return false;
            string binPath = Path.Combine(dir, "auth", "muse.auth.tokens", "6E61746976655F63726564656E7469616C735F7631.bin");
            if (!File.Exists(binPath))
            {
                s_cachedBinTicks = 0;
                s_cachedBinLen = 0;
                s_cachedDiskVerified = false;
                return false;
            }
            FileInfo fi = new FileInfo(binPath);
            long ticks = fi.LastWriteTimeUtc.Ticks;
            long len = fi.Length;
            if (ticks == s_cachedBinTicks && len == s_cachedBinLen)
            {
                return s_cachedDiskVerified;
            }
            bool res = VerifyPersistedAuthDir(dir);
            s_cachedBinTicks = ticks;
            s_cachedBinLen = len;
            s_cachedDiskVerified = res;
            return res;
        }
        catch
        {
            return false;
        }
    }

    private static bool VerifyPersistedAuthDir(string dir)
    {
        try
        {
            if (string.IsNullOrEmpty(dir)) return false;
            string defPath = Path.Combine(dir, "auth", "defaults.json");
            string binPath = Path.Combine(dir, "auth", "muse.auth.tokens", "6E61746976655F63726564656E7469616C735F7631.bin");
            if (!File.Exists(defPath) || !File.Exists(binPath)) return false;
            string defJson = File.ReadAllText(defPath, Encoding.UTF8);
            if (defJson.IndexOf("\"muse_has_authenticated\"", StringComparison.Ordinal) < 0 ||
                (defJson.IndexOf(":true", StringComparison.OrdinalIgnoreCase) < 0 &&
                 defJson.IndexOf(": true", StringComparison.OrdinalIgnoreCase) < 0))
            {
                return false;
            }
            byte[] enc = File.ReadAllBytes(binPath);
            string plain = UnprotectLocalUserUtf8(enc);
            if (string.IsNullOrEmpty(plain)) return false;
            if (plain.IndexOf("\"requiresIdentityVerification\":true", StringComparison.OrdinalIgnoreCase) >= 0 ||
                plain.IndexOf("\"requiresIdentityVerification\": true", StringComparison.OrdinalIgnoreCase) >= 0)
            {
                return false;
            }
            return ExtractNonEmptyJsonStringField(plain, "abraToken") &&
                   ExtractNonEmptyJsonStringField(plain, "frlToken");
        }
        catch
        {
            return false;
        }
    }

    private static byte[] ProtectLocalUserBytes(byte[] plain)
    {
        IntPtr hDesc;
        int hr = NCryptCreateProtectionDescriptor("LOCAL=user", 0, out hDesc);
        if (hr != 0) throw new Exception("NCryptCreateProtectionDescriptor failed: 0x" + hr.ToString("X8"));
        try
        {
            IntPtr pbOut;
            uint cbOut;
            hr = NCryptProtectSecret(hDesc, 0, plain, (uint)plain.Length, IntPtr.Zero, IntPtr.Zero, out pbOut, out cbOut);
            if (hr != 0) throw new Exception("NCryptProtectSecret failed: 0x" + hr.ToString("X8"));
            try
            {
                byte[] res = new byte[cbOut];
                Marshal.Copy(pbOut, res, 0, (int)cbOut);
                return res;
            }
            finally
            {
                if (pbOut != IntPtr.Zero) LocalFree(pbOut);
            }
        }
        finally
        {
            if (hDesc != IntPtr.Zero) NCryptCloseProtectionDescriptor(hDesc);
        }
    }

    private static string ToUpperHex(string ascii)
    {
        byte[] b = Encoding.UTF8.GetBytes(ascii);
        StringBuilder sb = new StringBuilder(b.Length * 2);
        foreach (byte x in b) sb.Append(x.ToString("X2"));
        return sb.ToString();
    }

    private static Assembly s_rootAsm;
    private static string s_instanceDataDir = "";

    [STAThread]
    public static void Main(string[] args)
    {
        EnablePerMonitorDpiV2();
        string baseDir = AppDomain.CurrentDomain.BaseDirectory;
        string dataDir = Environment.GetEnvironmentVariable("MUSE_INSTANCE_DATA_DIR");
        string proxy = "";
        string cdpPort = "";
        int bridgePort = 0;
        string warDir = Environment.GetEnvironmentVariable("MUSE_WAR_DIR");
        string versionStr = "6.39.200.0";
        string protoMode = "";
        string protoEmail = "";
        string protoPassword = "";
        string protoOtp = "";
        string protoAuthState = "";
        string protoTempToken = "";
        string protoDatr = "";
        string protoDeviceId = "";
        string protoWaterfallId = "";
        string outJsonPath = "";
        string verifyAuthDir = "";
        bool startBgHidden = false;

        for (int i = 0; i < args.Length; i++)
        {
            string a = args[i];
            if (a == "--data-dir" && i + 1 < args.Length) dataDir = args[++i];
            else if (a == "--verify-auth-dir" && i + 1 < args.Length) verifyAuthDir = args[++i];
            else if (a == "--proxy" && i + 1 < args.Length) proxy = args[++i];
            else if (a == "--cdp-port" && i + 1 < args.Length) cdpPort = args[++i];
            else if (a == "--bridge-port" && i + 1 < args.Length) int.TryParse(args[++i], out bridgePort);
            else if (a == "--war-dir" && i + 1 < args.Length) warDir = args[++i];
            else if (a == "--app-version" && i + 1 < args.Length) versionStr = args[++i];
            else if (a == "--bg-hidden") startBgHidden = true;
            else if (a == "--protocol-send-otp") protoMode = "send_otp";
            else if (a == "--protocol-login-password") protoMode = "login_password";
            else if (a == "--protocol-confirm-otp") protoMode = "confirm_otp";
            else if (a == "--email" && i + 1 < args.Length) protoEmail = args[++i];
            else if (a == "--password" && i + 1 < args.Length) protoPassword = args[++i];
            else if (a == "--otp" && i + 1 < args.Length) protoOtp = args[++i];
            else if (a == "--auth-state" && i + 1 < args.Length) protoAuthState = args[++i];
            else if (a == "--temp-token" && i + 1 < args.Length) protoTempToken = args[++i];
            else if (a == "--datr" && i + 1 < args.Length) protoDatr = args[++i];
            else if (a == "--device-id" && i + 1 < args.Length) protoDeviceId = args[++i];
            else if (a == "--waterfall-id" && i + 1 < args.Length) protoWaterfallId = args[++i];
            else if (a == "--out-json" && i + 1 < args.Length) outJsonPath = args[++i];
        }

        if (bridgePort == 0 && !string.IsNullOrEmpty(cdpPort))
        {
            int cp;
            if (int.TryParse(cdpPort, out cp) && cp > 1024 && cp < 64000) bridgePort = cp + 1000;
        }

        Environment.SetEnvironmentVariable("DOTNET_ReadyToRun", "0");

        if (!string.IsNullOrEmpty(proxy))
        {
            Environment.SetEnvironmentVariable("HTTP_PROXY", proxy);
            Environment.SetEnvironmentVariable("HTTPS_PROXY", proxy);
            Environment.SetEnvironmentVariable("ALL_PROXY", proxy);
            Environment.SetEnvironmentVariable("NO_PROXY", "127.0.0.1,localhost");
            Environment.SetEnvironmentVariable("http_proxy", proxy);
            Environment.SetEnvironmentVariable("https_proxy", proxy);
            Environment.SetEnvironmentVariable("all_proxy", proxy);
            Environment.SetEnvironmentVariable("no_proxy", "127.0.0.1,localhost");
            try
            {
                WebProxy wp = new WebProxy(new Uri(proxy), true);
                WebRequest.DefaultWebProxy = wp;
                Assembly netHttpAsm = null;
                try { netHttpAsm = Assembly.Load("System.Net.Http"); } catch { }
                Type hcType = (netHttpAsm != null ? netHttpAsm.GetType("System.Net.Http.HttpClient", false) : null)
                    ?? Type.GetType("System.Net.Http.HttpClient, System.Net.Http", false);
                if (hcType != null)
                {
                    PropertyInfo dp = hcType.GetProperty("DefaultProxy", BindingFlags.Static | BindingFlags.Public);
                    if (dp != null && dp.CanWrite) dp.SetValue(null, wp, null);
                }
            }
            catch { }
        }

        string wvArgs = "";
        if (!string.IsNullOrEmpty(cdpPort))
        {
            wvArgs += "--remote-debugging-port=" + cdpPort + " --remote-allow-origins=* ";
        }
        if (!string.IsNullOrEmpty(proxy))
        {
            wvArgs += "--proxy-server=" + proxy + " --proxy-bypass-list=127.0.0.1;localhost ";
        }
        wvArgs += "--disable-notifications --suppress-message-center-popups --webrtc-ip-handling-policy=disable_non_proxied_udp --disable-backgrounding-occluded-windows --disable-renderer-backgrounding --disable-background-timer-throttling --disable-features=CalculateNativeWindowOcclusion,WebNotifications";
        Environment.SetEnvironmentVariable("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", wvArgs.Trim());

        SetDefaultDllDirectories(0x00001000);
        AddDllDirectory(baseDir);

        if (!string.IsNullOrEmpty(verifyAuthDir))
        {
            bool okAuth = VerifyPersistedAuthDir(verifyAuthDir);
            Console.Write(okAuth ? "VERIFIED_TRUE" : "VERIFIED_FALSE");
            return;
        }
        s_instanceDataDir = dataDir ?? "";

        // Headless Pure-HTTP Protocol Login Mode (Zero UI, Zero Window, Direct Native Auth Persistence!)
        if (!string.IsNullOrEmpty(protoMode))
        {
            string jsonOut = RunHeadlessProtocolAuth(
                baseDir, protoMode, dataDir, protoEmail, protoPassword, protoOtp,
                protoAuthState, protoTempToken, protoDatr, protoDeviceId, protoWaterfallId
            );
            if (!string.IsNullOrEmpty(outJsonPath))
            {
                File.WriteAllText(outJsonPath, jsonOut, new UTF8Encoding(false));
            }
            return;
        }

        string localWar = Path.Combine(baseDir, "winappsdk");
        if (string.IsNullOrEmpty(warDir) && Directory.Exists(localWar))
        {
            warDir = localWar;
        }
        if (string.IsNullOrEmpty(warDir))
        {
            string siblingWar = Path.Combine(Path.GetDirectoryName(baseDir.TrimEnd('\\', '/')) ?? baseDir, "winappsdk");
            if (Directory.Exists(siblingWar)) warDir = siblingWar;
        }
        if (!string.IsNullOrEmpty(warDir) && Directory.Exists(warDir))
        {
            AddDllDirectory(warDir);
            Environment.SetEnvironmentVariable("MICROSOFT_WINDOWSAPPRUNTIME_BASE_DIRECTORY", warDir);
            string curPath = Environment.GetEnvironmentVariable("PATH") ?? "";
            Environment.SetEnvironmentVariable("PATH", warDir + ";" + baseDir + ";" + curPath);
        }
        else
        {
            string curPath = Environment.GetEnvironmentVariable("PATH") ?? "";
            Environment.SetEnvironmentVariable("PATH", baseDir + ";" + curPath);
        }

        string resolvedWarDir = warDir;
        AppDomain.CurrentDomain.AssemblyResolve += (sender, resolveArgs) =>
        {
            try
            {
                string simpleName = new AssemblyName(resolveArgs.Name).Name + ".dll";
                string p1 = Path.Combine(baseDir, simpleName);
                if (File.Exists(p1)) return Assembly.LoadFrom(p1);
                if (!string.IsNullOrEmpty(resolvedWarDir))
                {
                    string p2 = Path.Combine(resolvedWarDir, simpleName);
                    if (File.Exists(p2)) return Assembly.LoadFrom(p2);
                }
            }
            catch { }
            return null;
        };

        uint[] versions = new uint[] { 0x00020007, 0x00020006, 0x00020005, 0x00020004 };
        foreach (uint v in versions)
        {
            try
            {
                int hr = MddBootstrapInitialize2(v, "", 0UL, 0U);
                if (hr >= 0) break;
            }
            catch { }
        }

        try
        {
            Assembly coreAsm = Assembly.LoadFrom(Path.Combine(baseDir, "Muse.Core.dll"));
            Type wvOv = coreAsm.GetType("Muse.Core.Web.WebViewOverrides", false);
            if (wvOv != null)
            {
                RuntimeHelpers.RunClassConstructor(wvOv.TypeHandle);
                FieldInfo fLabels = wvOv.GetField("Labels", BindingFlags.Static | BindingFlags.Public | BindingFlags.NonPublic);
                if (fLabels != null)
                {
                    IDictionary dict = fLabels.GetValue(null) as IDictionary;
                    if (dict != null) dict.Clear();
                }
            }
        }
        catch { }

        string rootDll = Path.Combine(baseDir, "Muse.Root.dll");
        s_rootAsm = Assembly.LoadFrom(rootDll);

        if (!string.IsNullOrEmpty(dataDir))
        {
            Directory.CreateDirectory(dataDir);
            Type appPaths = s_rootAsm.GetType("Muse.AppPaths", true);
            RuntimeHelpers.RunClassConstructor(appPaths.TypeHandle);
            FieldInfo fLocal = appPaths.GetField("<LocalFolder>k__BackingField", BindingFlags.Static | BindingFlags.NonPublic);
            FieldInfo fRoot = appPaths.GetField("<DataRoot>k__BackingField", BindingFlags.Static | BindingFlags.NonPublic);
            FieldInfo fVer = appPaths.GetField("<VersionText>k__BackingField", BindingFlags.Static | BindingFlags.NonPublic);
            if (fLocal != null) fLocal.SetValue(null, dataDir);
            if (fRoot != null) fRoot.SetValue(null, dataDir);
            if (fVer != null) fVer.SetValue(null, versionStr);
        }

        if (bridgePort > 0)
        {
            Thread bt = new Thread(() => RunControlBridge(bridgePort));
            bt.IsBackground = true;
            bt.Start();
        }

        // UI-thread-safe initial window placement + pixel-invisible alpha=0 WebView2 GPU swapchain warmup!
        Thread initWinThread = new Thread(() =>
        {
            bool wantsHidden = startBgHidden;
            s_desktopVisible = !wantsHidden;
            s_windowMode = wantsHidden ? "hidden" : "desktop";
            object boundSyncCtx = null;
            object boundMainWin = null;
            IntPtr boundHw = IntPtr.Zero;
            for (int attempt = 0; attempt < 900; attempt++)
            {
                try
                {
                    Type appType = s_rootAsm != null ? s_rootAsm.GetType("Muse.App", false) : null;
                    object appInst = appType != null ? GetFld(null, appType, "<Instance>k__BackingField") : null;
                    object syncCtx = appInst != null ? GetFld(appInst, appType, "_dispatcherQueue") : null;
                    object mainWin = appInst != null ? GetFld(appInst, appType, "_mainWindow") : null;
                    IntPtr hw = ResolveTrueMainWindowHwnd(mainWin);
                    if (appInst != null && syncCtx != null && mainWin != null && hw != IntPtr.Zero)
                    {
                        boundSyncCtx = syncCtx;
                        boundMainWin = mainWin;
                        boundHw = hw;
                        RunOnUiThread(syncCtx, () =>
                        {
                            SilenceInProcessNotifications(appInst, mainWin);
                            if (wantsHidden && s_windowMode == "hidden")
                            {
                                ApplyBackgroundHiddenUi(mainWin, 1280, 780);
                            }
                            else if (!wantsHidden && s_windowMode == "desktop")
                            {
                                ApplyDesktopShowUi(mainWin, 1280, 780, false);
                            }
                            RefreshUiSnapshotInline(mainWin);
                        });
                        break;
                    }
                }
                catch { }
                Thread.Sleep(8);
            }

            // Background GPU swapchain warmup watcher: confirm WebView2 creates Intermediate D3D Window & renders its first
            // non-black frame while keeping the window in hot alpha=0 cloak standby (NEVER calling SW_HIDE)!
            if (boundHw != IntPtr.Zero)
            {
                for (int wIdx = 0; wIdx < 64; wIdx++)
                {
                    Thread.Sleep(250);
                    try
                    {
                        if (ProbeGpuFirstFrameReady(boundHw))
                        {
                            if (boundSyncCtx != null && s_windowMode == "hidden" && s_layeredCloakActive)
                            {
                                EnqueueUiFireAndForget(boundSyncCtx, () =>
                                {
                                    if (s_windowMode == "hidden" && s_layeredCloakActive && IsWindow(boundHw))
                                    {
                                        try { SetLayeredWindowAttributes(boundHw, 0, 0 /* drop from alpha=2 to 0 once swapchain is live */, 2); } catch { }
                                    }
                                });
                            }
                            break;
                        }
                    }
                    catch { }
                }
            }
        });
        initWinThread.IsBackground = true;
        initWinThread.Start();

        // Low-frequency non-blocking UI snapshot refresher (1.4s fire-and-forget TryEnqueue, ZERO blocking on /status!)
        Thread snapThread = new Thread(() =>
        {
            while (true)
            {
                Thread.Sleep(1400);
                try
                {
                    Type appType = s_rootAsm != null ? s_rootAsm.GetType("Muse.App", false) : null;
                    object appInst = appType != null ? GetFld(null, appType, "<Instance>k__BackingField") : null;
                    object syncCtx = appInst != null ? GetFld(appInst, appType, "_dispatcherQueue") : null;
                    object mainWin = appInst != null ? GetFld(appInst, appType, "_mainWindow") : null;
                    if (appInst != null && syncCtx != null && mainWin != null)
                    {
                        EnqueueUiFireAndForget(syncCtx, () => RefreshUiSnapshotInline(mainWin));
                    }
                }
                catch { }
            }
        });
        snapThread.IsBackground = true;
        snapThread.Start();

        MethodInfo entry = s_rootAsm.EntryPoint;
        ParameterInfo[] pars = entry.GetParameters();
        if (pars.Length == 0) entry.Invoke(null, null);
        else entry.Invoke(null, new object[] { new string[0] });
    }

    private static string JsonEsc(string s)
    {
        if (s == null) return "";
        return s.Replace("\\", "\\\\").Replace("\"", "\\\"").Replace("\r", "\\r").Replace("\n", "\\n");
    }

    private static object GetProp(object obj, string name)
    {
        if (obj == null) return null;
        PropertyInfo p = obj.GetType().GetProperty(name, BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic);
        return p != null ? p.GetValue(obj, null) : null;
    }

    private static void SetProp(object obj, string name, object val)
    {
        if (obj == null) return;
        PropertyInfo p = obj.GetType().GetProperty(name, BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic);
        if (p != null && p.CanWrite) p.SetValue(obj, val, null);
    }

    private static object GetFld(object obj, Type t, string name)
    {
        FieldInfo f = t.GetField(name, (obj == null ? BindingFlags.Static : BindingFlags.Instance) | BindingFlags.Public | BindingFlags.NonPublic);
        return f != null ? f.GetValue(obj) : null;
    }

    private static object CallMethod(object obj, string name, params object[] margs)
    {
        if (obj == null) return null;
        MethodInfo[] all = obj.GetType().GetMethods(BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic);
        foreach (MethodInfo m in all)
        {
            if (m.Name == name && m.GetParameters().Length == margs.Length)
            {
                return m.Invoke(obj, margs);
            }
        }
        return null;
    }

    public sealed class UiInvoker
    {
        public Action Work;
        public ManualResetEvent Done = new ManualResetEvent(false);
        public Exception Error;
        public bool Executed;
        public void Invoke()
        {
            Executed = true;
            try { Work(); }
            catch (Exception ex) { Error = ex; }
            finally { Done.Set(); }
        }
    }

    private static void RunOnUiThread(object dispatcher, Action work)
    {
        if (dispatcher == null)
        {
            work();
            return;
        }
        try
        {
            MethodInfo targetM = null;
            foreach (MethodInfo m in dispatcher.GetType().GetMethods(BindingFlags.Instance | BindingFlags.Public))
            {
                if (m.Name == "TryEnqueue" && m.GetParameters().Length == 1)
                {
                    targetM = m;
                    break;
                }
            }
            if (targetM != null)
            {
                UiInvoker inv = new UiInvoker { Work = work };
                Type delType = targetM.GetParameters()[0].ParameterType;
                Delegate del = Delegate.CreateDelegate(delType, inv, typeof(UiInvoker).GetMethod("Invoke"));
                object queued = targetM.Invoke(dispatcher, new object[] { del });
                if (queued is bool && (bool)queued)
                {
                    if (inv.Done.WaitOne(3500) && inv.Executed)
                    {
                        if (inv.Error != null) throw inv.Error;
                        return;
                    }
                }
            }
        }
        catch (Exception ex)
        {
            if (ex is TargetInvocationException) throw;
        }
        work();
    }

    public sealed class AsyncUiJob
    {
        public Action Work;
        public void Invoke()
        {
            try { Work(); }
            catch { }
            finally { Interlocked.Exchange(ref s_uiPollInFlight, 0); }
        }
    }

    private static void EnqueueUiFireAndForget(object dispatcher, Action work)
    {
        if (dispatcher == null) return;
        if (Interlocked.CompareExchange(ref s_uiPollInFlight, 1, 0) != 0) return;
        try
        {
            MethodInfo targetM = null;
            foreach (MethodInfo m in dispatcher.GetType().GetMethods(BindingFlags.Instance | BindingFlags.Public))
            {
                if (m.Name == "TryEnqueue" && m.GetParameters().Length == 1)
                {
                    targetM = m;
                    break;
                }
            }
            if (targetM != null)
            {
                AsyncUiJob job = new AsyncUiJob { Work = work };
                Type delType = targetM.GetParameters()[0].ParameterType;
                Delegate del = Delegate.CreateDelegate(delType, job, typeof(AsyncUiJob).GetMethod("Invoke"));
                object queued = targetM.Invoke(dispatcher, new object[] { del });
                if (queued is bool && (bool)queued) return;
            }
        }
        catch { }
        Interlocked.Exchange(ref s_uiPollInFlight, 0);
    }

    // Lightweight UI-thread snapshot update (NO giant authMgr.State.ToString() formatting!)
    private static void RefreshUiSnapshotInline(object mainWin)
    {
        if (mainWin == null) return;
        Type mwType = mainWin.GetType();
        object authComp = GetFld(mainWin, mwType, "_auth");
        object authMgr = GetProp(authComp, "Auth") ?? (authComp != null ? GetFld(authComp, authComp.GetType(), "<Auth>k__BackingField") : null);

        bool loggedIn = false, canUse = false, embedShows = false, firstRun = false;
        string uidStr = "";
        bool hasFlow = false, isSub = false, showsPwd = false;
        string flowStep = "", errMsg = "", contactTxt = "";

        object b1 = GetProp(authMgr, "IsLoggedIn");
        if (b1 is bool) loggedIn = (bool)b1;
        object b2 = GetProp(authMgr, "CanUseApplication");
        if (b2 is bool) canUse = (bool)b2;
        object b3 = GetFld(mainWin, mwType, "_embedShowsApplication");
        if (b3 is bool) embedShows = (bool)b3;
        object b4 = GetFld(mainWin, mwType, "_firstRunActive");
        if (b4 is bool) firstRun = (bool)b4;
        if (loggedIn && firstRun)
        {
            try
            {
                FieldInfo fFrAct = mwType.GetField("_firstRunActive", BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.Public);
                if (fFrAct != null) fFrAct.SetValue(mainWin, false);
                object fr = GetFld(mainWin, mwType, "FirstRun");
                if (fr != null) SetProp(fr, "Visibility", 1);
                firstRun = false;
            }
            catch { }
        }
        object uid = GetProp(authMgr, "UserId");
        if (uid != null) uidStr = uid.ToString();

        object flow = GetProp(authMgr, "NativeFlow") ?? (authMgr != null ? GetFld(authMgr, authMgr.GetType(), "nativeFlow") : null);
        if (flow != null)
        {
            hasFlow = true;
            object top = GetProp(flow, "Top");
            if (top != null) flowStep = top.GetType().Name;
            object sub = GetProp(flow, "IsSubmitting");
            if (sub is bool) isSub = (bool)sub;
            object em = GetProp(flow, "ErrorMessage");
            if (em != null) errMsg = em.ToString();
            object ct = GetProp(flow, "ContactText");
            if (ct != null)
            {
                contactTxt = ct.ToString();
                if (!string.IsNullOrEmpty(contactTxt) && contactTxt.IndexOf('@') > 0)
                {
                    s_lastManualEmail = contactTxt.Trim();
                }
            }
            object sp = GetProp(flow, "ShowsUsePasswordInstead");
            if (sp is bool) showsPwd = (bool)sp;
        }

        s_snapLoggedIn = loggedIn;
        s_snapCanUseApp = canUse;
        s_snapEmbedShows = embedShows;
        s_snapFirstRun = firstRun;
        s_snapUserId = uidStr ?? "";
        s_snapHasFlow = hasFlow;
        s_snapFlowStep = flowStep ?? "";
        s_snapIsSubmitting = isSub;
        s_snapErrMsg = errMsg ?? "";
        s_snapContactText = contactTxt ?? "";
        s_snapShowsUsePwd = showsPwd;
        s_snapReady = true;
    }

    private static string HandleBridgeRequest(string rawPath)
    {
        Type appType = s_rootAsm.GetType("Muse.App", false);
        object appInst = appType != null ? GetFld(null, appType, "<Instance>k__BackingField") : null;
        if (appInst == null)
        {
            return "{\"ok\":true,\"ready\":false}";
        }
        object syncCtx = GetFld(appInst, appType, "_dispatcherQueue");
        object mainWin = GetFld(appInst, appType, "_mainWindow");
        if (mainWin == null)
        {
            return "{\"ok\":true,\"ready\":false,\"hasApp\":true}";
        }
        Type mwType = mainWin.GetType();
        object authComp = GetFld(mainWin, mwType, "_auth");
        object authMgr = GetProp(authComp, "Auth") ?? (authComp != null ? GetFld(authComp, authComp.GetType(), "<Auth>k__BackingField") : null);
        if (rawPath.StartsWith("/debug"))
        {
            StringBuilder dsb = new StringBuilder();
            dsb.Append("{\"mwType\":\"").Append(JsonEsc(mwType.FullName)).Append("\"");
            dsb.Append(",\"hasSyncCtx\":").Append(syncCtx != null ? "true" : "false");
            dsb.Append(",\"syncType\":\"").Append(syncCtx != null ? JsonEsc(syncCtx.GetType().FullName) : "").Append("\"");
            dsb.Append(",\"hasAuth\":\"").Append(authMgr != null ? JsonEsc(authMgr.GetType().FullName) : "null").Append("\"");
            if (authMgr != null)
            {
                dsb.Append(",\"fields\":[");
                FieldInfo[] fs = authMgr.GetType().GetFields(BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic);
                for (int fi = 0; fi < fs.Length; fi++)
                {
                    if (fi > 0) dsb.Append(",");
                    object fv = null;
                    try { fv = fs[fi].GetValue(authMgr); } catch { }
                    dsb.Append("\"").Append(JsonEsc(fs[fi].Name + "=" + (fv == null ? "null" : fv.GetType().Name + ":" + fv.ToString()))).Append("\"");
                }
                dsb.Append("]");
            }
            dsb.Append("}");
            return dsb.ToString();
        }

        string pathPart = rawPath;
        string queryPart = "";
        int qIdx = rawPath.IndexOf('?');
        if (qIdx >= 0)
        {
            pathPart = rawPath.Substring(0, qIdx);
            queryPart = rawPath.Substring(qIdx + 1);
        }

        string cmd = "";
        string val = "";
        if (!string.IsNullOrEmpty(queryPart))
        {
            foreach (string kv in queryPart.Split('&'))
            {
                int eq = kv.IndexOf('=');
                if (eq > 0)
                {
                    string k = kv.Substring(0, eq);
                    string v = Uri.UnescapeDataString(kv.Substring(eq + 1).Replace("+", "%20"));
                    if (k == "cmd") cmd = v;
                    else if (k == "val") val = v;
                }
            }
        }

        if (pathPart == "/frame")
        {
            bool wantPng = queryPart.IndexOf("fmt=png", StringComparison.OrdinalIgnoreCase) >= 0;
            IntPtr frameHwnd = ResolveTrueMainWindowHwnd(mainWin);
            return CaptureWindowFrameJson(frameHwnd, wantPng);
        }

        string actionNote = "";
        if (pathPart == "/win")
        {
            int reqX = 0, reqY = 0, reqW = 1280, reqH = 780;
            bool isRel = false;
            bool forceMount = false;
            long parentVal = 0;
            if (!string.IsNullOrEmpty(queryPart))
            {
                foreach (string kv in queryPart.Split('&'))
                {
                    int eq = kv.IndexOf('=');
                    if (eq > 0)
                    {
                        string k = kv.Substring(0, eq);
                        string v = kv.Substring(eq + 1);
                        if (k == "x") int.TryParse(v, out reqX);
                        else if (k == "y") int.TryParse(v, out reqY);
                        else if (k == "w") int.TryParse(v, out reqW);
                        else if (k == "h") int.TryParse(v, out reqH);
                        else if (k == "rel") isRel = (v == "1" || v == "true");
                        else if (k == "force") forceMount = (v == "1" || v == "true");
                        else if (k == "parent")
                        {
                            ulong up;
                            if (ulong.TryParse(v, out up)) parentVal = unchecked((long)up);
                            else long.TryParse(v, out parentVal);
                        }
                    }
                }
            }

            IntPtr targetOwner = new IntPtr(parentVal);
            IntPtr fastHwnd = ResolveTrueMainWindowHwnd(mainWin);
            // Ultra-fast 0.1ms zero-UI-thread drag/resize path when already in embedded mode (uncloaked) with the same owner!
            if (cmd == "embed" && !forceMount && !s_layeredCloakActive && parentVal != 0 && s_windowMode == "embedded" && s_embeddedParent == targetOwner && fastHwnd != IntPtr.Zero && IsWindow(targetOwner))
            {
                int sx, sy;
                ResolveEmbedScreenCoords(targetOwner, reqX, reqY, isRel, out sx, out sy);
                int tw = Math.Max(200, reqW);
                int th = Math.Max(160, reqH);
                int padL, padT, padR, padB;
                ComputeDwmInvisibleFrameMargins(fastHwnd, out padL, out padT, out padR, out padB);
                int adjX = sx - padL;
                int adjY = sy - padT;
                int adjW = tw + padL + padR;
                int adjH = th + padT + padB;
                WINRECT fwr;
                if (GetWindowRect(fastHwnd, out fwr))
                {
                    int cw = fwr.Right - fwr.Left;
                    int ch = fwr.Bottom - fwr.Top;
                    bool sameSize = Math.Abs(cw - adjW) <= 1 && Math.Abs(ch - adjH) <= 1;
                    bool samePos = Math.Abs(fwr.Left - adjX) <= 1 && Math.Abs(fwr.Top - adjY) <= 1;
                    if (!samePos || !sameSize)
                    {
                        if (sameSize)
                        {
                            SetWindowPos(fastHwnd, IntPtr.Zero, adjX, adjY, 0, 0, 0x0001 | 0x0004 | 0x0010 | 0x0200);
                        }
                        else
                        {
                            SetWindowPos(fastHwnd, IntPtr.Zero, adjX, adjY, adjW, adjH, 0x0004 | 0x0010 | 0x0200 | 0x4000);
                        }
                    }
                }
                else
                {
                    SetWindowPos(fastHwnd, IntPtr.Zero, adjX, adjY, adjW, adjH, 0x0004 | 0x0010 | 0x0200 | 0x4000);
                }
                LockOwnerRelativeAnchor(targetOwner, adjX, adjY, adjW, adjH);
                EnsureOwnerFollowHook(targetOwner);
                s_lastTargetW = tw;
                s_lastTargetH = th;
                actionNote = "window_embedded_fast";
            }
            else
            {
                RunOnUiThread(syncCtx, () =>
                {
                    if (cmd == "embed" && parentVal != 0)
                    {
                        ApplyEmbedIntoParentUi(mainWin, targetOwner, reqX, reqY, Math.Max(200, reqW), Math.Max(160, reqH), isRel);
                        actionNote = "window_embedded";
                    }
                    else if (cmd == "hide")
                    {
                        ApplyBackgroundHiddenUi(mainWin, reqW, reqH);
                        actionNote = "window_hidden_background";
                    }
                    else if (cmd == "show" || cmd == "undock")
                    {
                        ApplyDesktopShowUi(mainWin, reqW, reqH > 760 ? reqH : 800, false);
                        actionNote = "window_shown_desktop";
                    }
                    else if (cmd == "focus")
                    {
                        ApplyDesktopShowUi(mainWin, reqW, reqH > 760 ? reqH : 800, true);
                        actionNote = "window_focused_top";
                    }
                    else if (cmd == "resize")
                    {
                        IntPtr hw = ResolveTrueMainWindowHwnd(mainWin);
                        if (hw != IntPtr.Zero)
                        {
                            SetWindowPos(hw, IntPtr.Zero, 0, 0, reqW, reqH, 0x0002 | 0x0004 | 0x0010 | 0x4000);
                            s_lastTargetW = reqW;
                            s_lastTargetH = reqH;
                        }
                        actionNote = "window_resized";
                    }
                });
            }
        }
        if (pathPart == "/act" && !string.IsNullOrEmpty(cmd))
        {
            RunOnUiThread(syncCtx, () =>
            {
                object flow = GetProp(authMgr, "NativeFlow") ?? (authMgr != null ? GetFld(authMgr, authMgr.GetType(), "nativeFlow") : null);
                if (cmd == "start_login")
                {
                    if (flow == null && authMgr != null)
                    {
                        CallMethod(authMgr, "Login", false);
                        flow = GetProp(authMgr, "NativeFlow") ?? GetFld(authMgr, authMgr.GetType(), "nativeFlow");
                    }
                    if (flow != null) CallMethod(flow, "UsePhoneOrEmail");
                    actionNote = "started_email_flow";
                }
                else if (cmd == "submit_email")
                {
                    if (flow == null && authMgr != null)
                    {
                        CallMethod(authMgr, "Login", false);
                        flow = GetProp(authMgr, "NativeFlow") ?? GetFld(authMgr, authMgr.GetType(), "nativeFlow");
                    }
                    if (flow != null)
                    {
                        object top = GetProp(flow, "Top");
                        string topName = top != null ? top.GetType().Name : "";
                        if (topName != "Landing" && topName != "Contact")
                        {
                            CallMethod(flow, "UsePhoneOrEmail");
                        }
                        SetProp(flow, "ContactText", val);
                        CallMethod(flow, "ContactTextDidChange");
                        CallMethod(flow, "Submit");
                        actionNote = "submitted_email";
                    }
                }
                else if (cmd == "submit_otp")
                {
                    if (flow != null)
                    {
                        try { CallMethod(flow, "SetRememberDevice", true); } catch { }
                        SetProp(flow, "OtpCode", val);
                        CallMethod(flow, "Submit");
                        actionNote = "submitted_otp";
                    }
                }
                else if (cmd == "use_password")
                {
                    if (flow != null)
                    {
                        CallMethod(flow, "UsePasswordInstead");
                        actionNote = "switched_to_password";
                    }
                }
                else if (cmd == "submit_password")
                {
                    if (flow != null)
                    {
                        SetProp(flow, "Password", val);
                        CallMethod(flow, "Submit");
                        actionNote = "submitted_password";
                    }
                }
                else if (cmd == "select_account")
                {
                    if (flow != null)
                    {
                        int idx = 0;
                        int.TryParse(val, out idx);
                        CallMethod(flow, "SelectAccountAsync", idx);
                        actionNote = "selected_account_" + idx;
                    }
                }
                else if (cmd == "dismiss_first_run")
                {
                    try { CallMethod(appInst, "ForgetFirstRun"); } catch { }
                    FieldInfo fFrAct = mwType.GetField("_firstRunActive", BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.Public);
                    if (fFrAct != null) { try { fFrAct.SetValue(mainWin, false); } catch { } }
                    object fr = GetFld(mainWin, mwType, "FirstRun");
                    if (fr != null)
                    {
                        try { SetProp(fr, "Visibility", 1); } catch { }
                    }
                    actionNote = "dismissed_first_run";
                }
                RefreshUiSnapshotInline(mainWin);
            });
        }

        // ZERO UI-thread blocking on /status! Read directly from volatile snapshot cache (< 0.01ms)!
        if (!s_snapReady)
        {
            EnqueueUiFireAndForget(syncCtx, () => RefreshUiSnapshotInline(mainWin));
        }

        int winW = s_lastTargetW, winH = s_lastTargetH;
        IntPtr curHw = ResolveTrueMainWindowHwnd(mainWin);
        if (curHw != IntPtr.Zero && s_windowMode != "embedded")
        {
            WINRECT wr;
            if (GetWindowRect(curHw, out wr) && (wr.Right - wr.Left) > 0 && (wr.Bottom - wr.Top) > 0)
            {
                winW = wr.Right - wr.Left;
                winH = wr.Bottom - wr.Top;
            }
        }

        bool diskVerified = VerifyPersistedAuthDirCached(s_instanceDataDir);
        bool isLoggedIn = s_snapReady ? s_snapLoggedIn : diskVerified;
        bool canUseApp = s_snapReady ? s_snapCanUseApp : diskVerified;
        bool embedShows = s_snapReady ? s_snapEmbedShows : diskVerified;

        StringBuilder sb = new StringBuilder();
        sb.Append("{\"ok\":true,\"ready\":true,\"bridgeVer\":28");
        sb.Append(",\"mainHwnd\":").Append(curHw.ToInt64());
        sb.Append(",\"gpuWarmed\":").Append(s_gpuCompositorWarmed ? "true" : "false");
        sb.Append(",\"cloaked\":").Append(s_layeredCloakActive ? "true" : "false");
        sb.Append(",\"notificationsSilenced\":").Append(s_notificationsSilenced ? "true" : "false");
        sb.Append(",\"diskTokenVerified\":").Append(diskVerified ? "true" : "false");
        sb.Append(",\"desktopVisible\":").Append(s_desktopVisible ? "true" : "false");
        sb.Append(",\"windowMode\":\"").Append(JsonEsc(s_windowMode)).Append("\"");
        sb.Append(",\"windowWidth\":").Append(winW);
        sb.Append(",\"windowHeight\":").Append(winH);
        sb.Append(",\"isLoggedIn\":").Append(isLoggedIn ? "true" : "false");
        sb.Append(",\"canUseApp\":").Append(canUseApp ? "true" : "false");
        sb.Append(",\"embedShowsApp\":").Append(embedShows ? "true" : "false");
        sb.Append(",\"firstRunActive\":").Append(s_snapFirstRun ? "true" : "false");
        sb.Append(",\"userId\":\"").Append(JsonEsc(s_snapUserId)).Append("\"");
        sb.Append(",\"authState\":\"").Append(isLoggedIn ? "Authenticated" : "SignedOut").Append("\"");
        sb.Append(",\"hasFlow\":").Append(s_snapHasFlow ? "true" : "false");
        sb.Append(",\"flowStep\":\"").Append(JsonEsc(s_snapFlowStep)).Append("\"");
        sb.Append(",\"isSubmitting\":").Append(s_snapIsSubmitting ? "true" : "false");
        sb.Append(",\"errorMessage\":\"").Append(JsonEsc(s_snapErrMsg)).Append("\"");
        sb.Append(",\"contactText\":\"").Append(JsonEsc(s_snapContactText)).Append("\"");
        sb.Append(",\"lastManualEmail\":\"").Append(JsonEsc(s_lastManualEmail)).Append("\"");
        sb.Append(",\"showsUsePassword\":").Append(s_snapShowsUsePwd ? "true" : "false");
        if (!string.IsNullOrEmpty(actionNote))
        {
            sb.Append(",\"action\":\"").Append(JsonEsc(actionNote)).Append("\"");
        }
        sb.Append("}");
        return sb.ToString();
    }

    private static object AwaitTaskObj(object taskObj)
    {
        if (taskObj == null) return null;
        MethodInfo mGetAwaiter = taskObj.GetType().GetMethod("GetAwaiter", BindingFlags.Instance | BindingFlags.Public);
        object awaiter = mGetAwaiter.Invoke(taskObj, null);
        MethodInfo mGetResult = awaiter.GetType().GetMethod("GetResult", BindingFlags.Instance | BindingFlags.Public);
        return mGetResult.Invoke(awaiter, null);
    }

    private static string RunHeadlessProtocolAuth(
        string baseDir,
        string mode,
        string dataDir,
        string email,
        string password,
        string otpCode,
        string authState,
        string tempToken,
        string datr,
        string deviceId,
        string waterfallId)
    {
        try
        {
            Assembly authAsm = Assembly.LoadFrom(Path.Combine(baseDir, "Muse.Auth.dll"));
            if (string.IsNullOrEmpty(deviceId)) deviceId = Guid.NewGuid().ToString("D").ToUpperInvariant();
            if (string.IsNullOrEmpty(waterfallId)) waterfallId = Guid.NewGuid().ToString("D");

            Type tEnvDef = authAsm.GetType("Muse.Auth.AuthEnvironmentDefaults", true);
            object env = tEnvDef.GetMethod("Make", BindingFlags.Static | BindingFlags.Public | BindingFlags.NonPublic).Invoke(null, null);
            SetProp(env, "DeviceId", (Func<string>)(() => deviceId));
            object transport = tEnvDef.GetProperty("Transport", BindingFlags.Static | BindingFlags.Public | BindingFlags.NonPublic).GetValue(null, null);
            string userAgent = (string)tEnvDef.GetProperty("UserAgent", BindingFlags.Static | BindingFlags.Public | BindingFlags.NonPublic).GetValue(null, null);

            Type tSink = authAsm.GetType("Muse.Auth.NoopAuthEventSink", true);
            object sink = Activator.CreateInstance(tSink, true);

            Type tDatr = authAsm.GetType("Muse.Auth.AuthDatrStore", true);
            ConstructorInfo cDatr = tDatr.GetConstructors(BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic)[0];
            object datrStore = cDatr.Invoke(new object[] { datr ?? "", null });

            Type tPwd = authAsm.GetType("Muse.Auth.PasswordEncryptor", true);
            MethodInfo mRand = tPwd.GetMethod("SecureRandomBytes", BindingFlags.Static | BindingFlags.Public | BindingFlags.NonPublic);
            Func<int, byte[]> fnRand = n => (byte[])mRand.Invoke(null, new object[] { n });
            Func<DateTimeOffset> fnNow = () => DateTimeOffset.UtcNow;
            ConstructorInfo cPwd = null;
            foreach (ConstructorInfo ci in tPwd.GetConstructors(BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic))
            {
                if (ci.GetParameters().Length == 2) { cPwd = ci; break; }
            }
            object pwdEnc = cPwd.Invoke(new object[] { fnRand, fnNow });

            Type tApi = authAsm.GetType("Muse.Auth.HatchAuthAPI", true);
            ConstructorInfo cApi = tApi.GetConstructors(BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic)[0];
            object api = cApi.Invoke(new object[]
            {
                env,
                transport,
                sink,
                pwdEnc,
                datrStore,
                (Func<string>)(() => waterfallId),
                (Func<string>)(() => "welcome")
            });

            if (mode == "send_otp" || mode == "login_password")
            {
                MethodInfo mStart = tApi.GetMethod("StartAsync", BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic);
                object startRes = AwaitTaskObj(mStart.Invoke(api, new object[] { datr ?? "", CancellationToken.None }));
                string tt = (GetProp(startRes, "AccessToken") ?? "").ToString();
                string curDatr = (GetProp(datrStore, "Datr") ?? GetProp(startRes, "IdForAymh") ?? "").ToString();
                object encKey = GetProp(startRes, "PasswordEncryption");

                MethodInfo mSend = tApi.GetMethod("SendOtpAsync", BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic);
                object sendRes = AwaitTaskObj(mSend.Invoke(api, new object[]
                {
                    email, "US", null, tt, false, false, null, CancellationToken.None
                }));
                string st = (GetProp(sendRes, "AuthState") ?? "").ToString();
                object codeSentObj = GetProp(sendRes, "CodeSent");
                bool pwdAvail = false;
                object paObj = GetProp(sendRes, "PasswordLoginAvailable");
                if (paObj is bool) pwdAvail = (bool)paObj;
                bool signUpOnWeb = false;
                object swObj = GetProp(sendRes, "SignUpOnWeb");
                if (swObj is bool) signUpOnWeb = (bool)swObj;

                // Priority 1: Password-first direct login if password was supplied!
                if (mode == "login_password" && !string.IsNullOrEmpty(password) && encKey != null && !string.IsNullOrEmpty(st))
                {
                    string fallbackReason = "";
                    try
                    {
                        MethodInfo mConfirmPwd = tApi.GetMethod("ConfirmPasswordAsync", BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic);
                        object pwdOutcome = AwaitTaskObj(mConfirmPwd.Invoke(api, new object[]
                        {
                            st, password, encKey, tt, true, CancellationToken.None
                        }));
                        string pwdOutType = pwdOutcome != null ? pwdOutcome.GetType().Name : "null";
                        if (pwdOutType == "AccountSelection")
                        {
                            object sel = GetProp(pwdOutcome, "Value");
                            IList accts = GetProp(sel, "Accounts") as IList;
                            if (accts != null && accts.Count > 0)
                            {
                                MethodInfo mSel = tApi.GetMethod("SelectAccountAsync", BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic);
                                pwdOutcome = AwaitTaskObj(mSel.Invoke(api, new object[] { sel, accts[0], tt, CancellationToken.None }));
                                pwdOutType = pwdOutcome != null ? pwdOutcome.GetType().Name : "null";
                            }
                        }

                        if (pwdOutType == "Session")
                        {
                            // Password login succeeded directly without needing OTP! Persist immediately by delegating to Session persistence block below:
                            authState = st;
                            tempToken = tt;
                            datr = curDatr;
                            return PersistSessionOutcome(authAsm, transport, sink, datrStore, dataDir, deviceId, curDatr, pwdOutcome, "password_direct");
                        }

                        // Triggered 2FA / Checkpoint / Contact confirmation -> fall back to email OTP cleanly
                        fallbackReason = "账号触发二次验证 (" + pwdOutType + ")，已切换为邮箱验证码验证";
                        if (pwdOutType == "TwoFactor")
                        {
                            try
                            {
                                object chal = GetProp(pwdOutcome, "Value");
                                IList methods = GetProp(chal, "Methods") as IList;
                                if (chal != null && methods != null && methods.Count > 0)
                                {
                                    MethodInfo m2faSend = tApi.GetMethod("TwoFactorSendCodeAsync", BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic);
                                    if (m2faSend != null) AwaitTaskObj(m2faSend.Invoke(api, new object[] { chal, methods[0], tt, CancellationToken.None }));
                                }
                            }
                            catch { }
                        }
                    }
                    catch (Exception pex)
                    {
                        Exception pInner = pex;
                        while (pInner.InnerException != null) pInner = pInner.InnerException;
                        fallbackReason = pwdAvail
                            ? ("密码直登未通过 (" + pInner.Message + ")，已自动发送邮箱验证码")
                            : "该账号未设置密码或仅支持验证码登录，已自动发送邮箱验证码";
                    }

                    // Ensure a fresh OTP email is dispatched if initial CodeSent was false
                    string codeSentStr = codeSentObj != null ? codeSentObj.ToString() : "";
                    if (string.Equals(codeSentStr, "False", StringComparison.OrdinalIgnoreCase))
                    {
                        try
                        {
                            object resendRes = AwaitTaskObj(mSend.Invoke(api, new object[]
                            {
                                email, "US", st, tt, false, false, null, CancellationToken.None
                            }));
                            string st2 = (GetProp(resendRes, "AuthState") ?? "").ToString();
                            if (!string.IsNullOrEmpty(st2)) st = st2;
                            codeSentObj = GetProp(resendRes, "CodeSent") ?? "True";
                        }
                        catch { }
                    }

                    StringBuilder fb = new StringBuilder();
                    fb.Append("{\"ok\":true,\"mode\":\"otp_required\",\"authenticated\":false");
                    fb.Append(",\"fallbackReason\":\"").Append(JsonEsc(fallbackReason)).Append("\"");
                    fb.Append(",\"email\":\"").Append(JsonEsc(email)).Append("\"");
                    fb.Append(",\"authState\":\"").Append(JsonEsc(st)).Append("\"");
                    fb.Append(",\"tempToken\":\"").Append(JsonEsc(tt)).Append("\"");
                    fb.Append(",\"datr\":\"").Append(JsonEsc(curDatr)).Append("\"");
                    fb.Append(",\"deviceId\":\"").Append(JsonEsc(deviceId)).Append("\"");
                    fb.Append(",\"waterfallId\":\"").Append(JsonEsc(waterfallId)).Append("\"");
                    fb.Append(",\"passwordAvailable\":").Append(pwdAvail ? "true" : "false");
                    fb.Append(",\"signUpOnWeb\":").Append(signUpOnWeb ? "true" : "false");
                    fb.Append(",\"codeSent\":\"").Append(JsonEsc(codeSentObj != null ? codeSentObj.ToString() : "true")).Append("\"}");
                    return fb.ToString();
                }

                StringBuilder sb = new StringBuilder();
                sb.Append("{\"ok\":true,\"mode\":\"send_otp\",\"authenticated\":false");
                sb.Append(",\"email\":\"").Append(JsonEsc(email)).Append("\"");
                sb.Append(",\"authState\":\"").Append(JsonEsc(st)).Append("\"");
                sb.Append(",\"tempToken\":\"").Append(JsonEsc(tt)).Append("\"");
                sb.Append(",\"datr\":\"").Append(JsonEsc(curDatr)).Append("\"");
                sb.Append(",\"deviceId\":\"").Append(JsonEsc(deviceId)).Append("\"");
                sb.Append(",\"waterfallId\":\"").Append(JsonEsc(waterfallId)).Append("\"");
                sb.Append(",\"passwordAvailable\":").Append(pwdAvail ? "true" : "false");
                sb.Append(",\"signUpOnWeb\":").Append(signUpOnWeb ? "true" : "false");
                sb.Append(",\"codeSent\":\"").Append(JsonEsc(codeSentObj != null ? codeSentObj.ToString() : "true")).Append("\"");
                sb.Append("}");
                return sb.ToString();
            }
            else if (mode == "confirm_otp")
            {
                MethodInfo mConfirm = tApi.GetMethod("ConfirmOtpAsync", BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic);
                object outcome = AwaitTaskObj(mConfirm.Invoke(api, new object[]
                {
                    authState, otpCode, tempToken, true, CancellationToken.None
                }));

                string outType = outcome != null ? outcome.GetType().Name : "null";
                if (outType == "AccountSelection")
                {
                    object sel = GetProp(outcome, "Value");
                    IList accts = GetProp(sel, "Accounts") as IList;
                    if (accts != null && accts.Count > 0)
                    {
                        MethodInfo mSel = tApi.GetMethod("SelectAccountAsync", BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic);
                        outcome = AwaitTaskObj(mSel.Invoke(api, new object[] { sel, accts[0], tempToken, CancellationToken.None }));
                        outType = outcome != null ? outcome.GetType().Name : "null";
                    }
                }

                if (outType != "Session")
                {
                    return "{\"ok\":false,\"outcome\":\"" + JsonEsc(outType) + "\",\"error\":\"协议登录返回状态: " + JsonEsc(outcome != null ? outcome.ToString() : "null") + "\"}";
                }

                return PersistSessionOutcome(authAsm, transport, sink, datrStore, dataDir, deviceId, datr, outcome, "confirm_otp");
            }
            return "{\"ok\":false,\"error\":\"Unknown protocol mode\"}";
        }
        catch (Exception ex)
        {
            Exception inner = ex;
            while (inner.InnerException != null) inner = inner.InnerException;
            return "{\"ok\":false,\"error\":\"" + JsonEsc(inner.GetType().Name + ": " + inner.Message) + "\"}";
        }
    }

    private static string PersistSessionOutcome(
        Assembly authAsm,
        object transport,
        object sink,
        object datrStore,
        string dataDir,
        string deviceId,
        string datr,
        object outcome,
        string modeTag)
    {
        object creds = GetProp(outcome, "Value");
        string frlToken = (GetProp(creds, "FrlAccessToken") ?? "").ToString();
        string frlAccountId = (GetProp(creds, "FrlAccountId") ?? "").ToString();
        string abraToken = (GetProp(creds, "AbraAccessToken") ?? "").ToString();
        string abraUserId = (GetProp(creds, "AbraUserId") ?? "").ToString();
        string accountId = (GetProp(creds, "AccountId") ?? "").ToString();
        string refreshToken = (GetProp(creds, "RefreshToken") ?? "").ToString();
        string analyticsClaim = "";

        if (string.IsNullOrEmpty(frlToken))
        {
            return "{\"ok\":false,\"error\":\"未获取到 FRL 令牌\"}";
        }

        try
        {
            Type tAbra = authAsm.GetType("Muse.Auth.AbraTokenExchanger", true);
            object abraEx = System.Runtime.Serialization.FormatterServices.GetUninitializedObject(tAbra);
            FieldInfo fTr = tAbra.GetField("transport", BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.Public);
            FieldInfo fSk = tAbra.GetField("sink", BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.Public);
            FieldInfo fEp = tAbra.GetField("endpoint", BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.Public);
            FieldInfo fHb = tAbra.GetField("hatchApiBaseUrl", BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.Public);
            if (fTr != null) fTr.SetValue(abraEx, transport);
            if (fSk != null) fSk.SetValue(abraEx, sink);
            if (fEp != null) fEp.SetValue(abraEx, new Uri("https://api.meta.ai/proton/login"));
            if (fHb != null) fHb.SetValue(abraEx, new Uri("https://hatch-api.meta.ai"));

            MethodInfo mExResp = tAbra.GetMethod("ExchangeResponseAsync", BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic);
            object exResp = AwaitTaskObj(mExResp.Invoke(abraEx, new object[]
            {
                frlToken, false, CancellationToken.None, new Uri("https://api.meta.ai/proton/login"), null
            }));
            if (exResp != null)
            {
                string at = (GetProp(exResp, "AccessToken") ?? "").ToString();
                string uid = (GetProp(exResp, "AbraUserId") ?? "").ToString();
                string clm = (GetProp(exResp, "AnalyticsClaim") ?? "").ToString();
                string rt = (GetProp(exResp, "RefreshToken") ?? "").ToString();
                if (!string.IsNullOrEmpty(at)) abraToken = at;
                if (!string.IsNullOrEmpty(uid)) abraUserId = uid;
                if (!string.IsNullOrEmpty(clm)) analyticsClaim = clm;
                if (!string.IsNullOrEmpty(rt)) refreshToken = rt;
            }
        }
        catch { }

        string metaAcctId = !string.IsNullOrEmpty(accountId) ? accountId : frlAccountId;
        string loginId = Guid.NewGuid().ToString("D").ToUpperInvariant();
        string genId = Guid.NewGuid().ToString("D").ToUpperInvariant();

        string authDir = Path.Combine(dataDir, "auth");
        string tokDir = Path.Combine(authDir, "muse.auth.tokens");
        Directory.CreateDirectory(tokDir);

        File.WriteAllText(Path.Combine(authDir, "device-id"), deviceId, new UTF8Encoding(false));
        string curDatr = (GetProp(datrStore, "Datr") ?? datr ?? "").ToString();
        string defaultsJson = "{\"muse_native_auth_datr\":\"" + JsonEsc(curDatr)
            + "\",\"muse_native_auth_id_for_aymh\":\"" + JsonEsc(curDatr)
            + "\",\"muse_has_authenticated\":true}";
        File.WriteAllText(Path.Combine(authDir, "defaults.json"), defaultsJson, new UTF8Encoding(false));

        StringBuilder snapSb = new StringBuilder();
        snapSb.Append("{\"version\":1,\"snapshot\":{");
        snapSb.Append("\"loginID\":\"").Append(loginId).Append("\"");
        snapSb.Append(",\"generation\":\"").Append(genId).Append("\"");
        snapSb.Append(",\"frlToken\":\"").Append(JsonEsc(frlToken)).Append("\"");
        if (!string.IsNullOrEmpty(frlAccountId))
            snapSb.Append(",\"frlAccountID\":\"").Append(JsonEsc(frlAccountId)).Append("\"");
        if (!string.IsNullOrEmpty(abraToken))
            snapSb.Append(",\"abraToken\":\"").Append(JsonEsc(abraToken)).Append("\"");
        if (!string.IsNullOrEmpty(abraUserId))
            snapSb.Append(",\"abraUserID\":\"").Append(JsonEsc(abraUserId)).Append("\"");
        if (!string.IsNullOrEmpty(metaAcctId))
            snapSb.Append(",\"abraMetaAccountID\":\"").Append(JsonEsc(metaAcctId)).Append("\"");
        if (!string.IsNullOrEmpty(analyticsClaim))
            snapSb.Append(",\"abraAnalyticsClaim\":\"").Append(JsonEsc(analyticsClaim)).Append("\"");
        if (!string.IsNullOrEmpty(refreshToken))
            snapSb.Append(",\"refreshToken\":\"").Append(JsonEsc(refreshToken)).Append("\"");
        snapSb.Append(",\"requiresIdentityVerification\":false}}");

        byte[] encNative = ProtectLocalUserBytes(Encoding.UTF8.GetBytes(snapSb.ToString()));
        string nativeBinName = ToUpperHex("native_credentials_v1") + ".bin";
        foreach (string oldF in Directory.GetFiles(tokDir, "*.bin"))
        {
            try { File.Delete(oldF); } catch { }
        }
        File.WriteAllBytes(Path.Combine(tokDir, nativeBinName), encNative);

        StringBuilder outSb = new StringBuilder();
        outSb.Append("{\"ok\":true,\"authenticated\":true,\"mode\":\"").Append(JsonEsc(modeTag)).Append("\"");
        outSb.Append(",\"userId\":\"").Append(JsonEsc(abraUserId)).Append("\"");
        outSb.Append(",\"frlAccountId\":\"").Append(JsonEsc(frlAccountId)).Append("\"");
        outSb.Append(",\"hasAbraToken\":").Append(!string.IsNullOrEmpty(abraToken) ? "true" : "false");
        outSb.Append(",\"hasRefreshToken\":").Append(!string.IsNullOrEmpty(refreshToken) ? "true" : "false");
        outSb.Append(",\"savedTo\":\"").Append(JsonEsc(tokDir)).Append("\"}");
        return outSb.ToString();
    }

    private static void RunControlBridge(int port)
    {
        try
        {
            TcpListener listener = new TcpListener(IPAddress.Loopback, port);
            listener.Start();
            while (true)
            {
                TcpClient client = listener.AcceptTcpClient();
                ThreadPool.QueueUserWorkItem(_ =>
                {
                    try
                    {
                        using (client)
                        using (NetworkStream ns = client.GetStream())
                        {
                            ns.ReadTimeout = 5000;
                            ns.WriteTimeout = 5000;
                            byte[] buf = new byte[4096];
                            int n = ns.Read(buf, 0, buf.Length);
                            string req = n > 0 ? Encoding.UTF8.GetString(buf, 0, n) : "";
                            string firstLine = req.Split('\r', '\n')[0];
                            string[] parts = firstLine.Split(' ');
                            string rawPath = parts.Length >= 2 ? parts[1] : "/status";
                            string bodyJson;
                            try
                            {
                                bodyJson = HandleBridgeRequest(rawPath);
                            }
                            catch (Exception ex)
                            {
                                Exception inner = ex.InnerException ?? ex;
                                bodyJson = "{\"ok\":false,\"error\":\"" + JsonEsc(inner.Message) + "\"}";
                            }
                            byte[] bodyBytes = Encoding.UTF8.GetBytes(bodyJson);
                            string hdr = "HTTP/1.1 200 OK\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: "
                                + bodyBytes.Length + "\r\nConnection: close\r\n\r\n";
                            byte[] hdrBytes = Encoding.ASCII.GetBytes(hdr);
                            ns.Write(hdrBytes, 0, hdrBytes.Length);
                            ns.Write(bodyBytes, 0, bodyBytes.Length);
                        }
                    }
                    catch { }
                });
            }
        }
        catch { }
    }
}

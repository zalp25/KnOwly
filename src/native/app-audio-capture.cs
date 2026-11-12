// KnOwly helper: capture the audio of ONE process (and its child processes)
// with the Windows "process loopback" API (Windows 10 2004+ / Windows 11).
//
//   app-audio-capture.exe <pid>
//
// Writes raw 16 kHz mono 16-bit PCM to stdout until stdin closes or the
// process is killed. Messages go to stderr. Compiled on first use by
// src/services/app-audio.service.js with the csc.exe that ships with Windows
// (.NET Framework 4), so no extra tools are needed.
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;

static class AppAudioCapture
{
    const string VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK = "VAD\\Process_Loopback";
    static readonly Guid IID_IAudioClient = new Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2");
    static readonly Guid IID_IAudioCaptureClient = new Guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317");

    const uint AUDCLNT_STREAMFLAGS_LOOPBACK = 0x00020000;
    const uint AUDCLNT_STREAMFLAGS_EVENTCALLBACK = 0x00040000;
    const uint AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY = 0x08000000;
    const uint AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM = 0x80000000;
    const uint AUDCLNT_BUFFERFLAGS_SILENT = 0x2;

    [ComImport, Guid("72A22D78-CDE4-431D-B8CC-843A71199B6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IActivateAudioInterfaceAsyncOperation
    {
        void GetActivateResult(out int activateResult, [MarshalAs(UnmanagedType.IUnknown)] out object activatedInterface);
    }

    [ComImport, Guid("41D949AB-9862-444A-80F6-C261334DA5EB"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IActivateAudioInterfaceCompletionHandler
    {
        void ActivateCompleted(IActivateAudioInterfaceAsyncOperation activateOperation);
    }

    [ComImport, Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioClient
    {
        [PreserveSig] int Initialize(int shareMode, uint streamFlags, long hnsBufferDuration, long hnsPeriodicity, IntPtr pFormat, IntPtr audioSessionGuid);
        [PreserveSig] int GetBufferSize(out uint numBufferFrames);
        [PreserveSig] int GetStreamLatency(out long latency);
        [PreserveSig] int GetCurrentPadding(out uint numPaddingFrames);
        [PreserveSig] int IsFormatSupported(int shareMode, IntPtr pFormat, out IntPtr closestMatch);
        [PreserveSig] int GetMixFormat(out IntPtr deviceFormat);
        [PreserveSig] int GetDevicePeriod(out long defaultPeriod, out long minimumPeriod);
        [PreserveSig] int Start();
        [PreserveSig] int Stop();
        [PreserveSig] int Reset();
        [PreserveSig] int SetEventHandle(IntPtr eventHandle);
        [PreserveSig] int GetService([MarshalAs(UnmanagedType.LPStruct)] Guid riid, [MarshalAs(UnmanagedType.IUnknown)] out object service);
    }

    [ComImport, Guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioCaptureClient
    {
        [PreserveSig] int GetBuffer(out IntPtr data, out uint numFramesToRead, out uint flags, out ulong devicePosition, out ulong qpcPosition);
        [PreserveSig] int ReleaseBuffer(uint numFramesRead);
        [PreserveSig] int GetNextPacketSize(out uint numFramesInNextPacket);
    }

    [DllImport("Mmdevapi.dll", ExactSpelling = true, PreserveSig = false)]
    static extern void ActivateAudioInterfaceAsync(
        [MarshalAs(UnmanagedType.LPWStr)] string deviceInterfacePath,
        [MarshalAs(UnmanagedType.LPStruct)] Guid riid,
        IntPtr activationParams,
        IActivateAudioInterfaceCompletionHandler completionHandler,
        out IActivateAudioInterfaceAsyncOperation activationOperation);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr CreateEvent(IntPtr attributes, bool manualReset, bool initialState, string name);

    [DllImport("kernel32.dll")]
    static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);

    // The API rejects non-agile handlers (E_ILLEGAL_METHOD_CALL) and checks for
    // IAgileObject explicitly; .NET Framework CCWs do not expose it by default.
    [ComImport, Guid("94ea2b94-e9cc-49e0-c0ff-ee64ca8f5b90"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAgileObject { }

    [ComVisible(true), ClassInterface(ClassInterfaceType.None)]
    sealed class CompletionHandler : IActivateAudioInterfaceCompletionHandler, IAgileObject
    {
        public readonly ManualResetEvent Done = new ManualResetEvent(false);
        public int Result = -1;
        public object Client;

        public void ActivateCompleted(IActivateAudioInterfaceAsyncOperation op)
        {
            try { op.GetActivateResult(out Result, out Client); }
            catch (Exception e) { Result = Marshal.GetHRForException(e); }
            Done.Set();
        }
    }

    static int Fail(string message, int code)
    {
        Console.Error.WriteLine(message);
        return code;
    }

    [MTAThread]
    static int Main(string[] args)
    {
        uint pid;
        if (args.Length < 1 || !uint.TryParse(args[0], out pid))
            return Fail("usage: app-audio-capture <pid>", 2);

        // AUDIOCLIENT_ACTIVATION_PARAMS { ActivationType = PROCESS_LOOPBACK (1),
        //   TargetProcessId, ProcessLoopbackMode = INCLUDE_TARGET_PROCESS_TREE (0) }
        IntPtr activation = Marshal.AllocHGlobal(12);
        Marshal.WriteInt32(activation, 0, 1);
        Marshal.WriteInt32(activation, 4, (int)pid);
        Marshal.WriteInt32(activation, 8, 0);

        // PROPVARIANT { vt = VT_BLOB (65); BLOB { cbSize = 12; pBlobData } }
        IntPtr prop = Marshal.AllocHGlobal(24);
        for (int i = 0; i < 24; i++) Marshal.WriteByte(prop, i, 0);
        Marshal.WriteInt16(prop, 0, 65);
        Marshal.WriteInt32(prop, 8, 12);
        Marshal.WriteIntPtr(prop, 16, activation);

        var handler = new CompletionHandler();
        IActivateAudioInterfaceAsyncOperation op;
        try
        {
            ActivateAudioInterfaceAsync(VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK, IID_IAudioClient, prop, handler, out op);
        }
        catch (Exception e)
        {
            return Fail("activate failed: " + e.Message + " (потрібна Windows 10 2004 або новіша)", 3);
        }
        if (!handler.Done.WaitOne(5000)) return Fail("activate timeout", 3);
        if (handler.Result != 0 || handler.Client == null)
            return Fail("activate result 0x" + handler.Result.ToString("X8"), 3);

        var client = (IAudioClient)handler.Client;

        // WAVEFORMATEX: 16 kHz, mono, 16-bit PCM — what the speech pipeline expects.
        IntPtr fmt = Marshal.AllocHGlobal(18);
        Marshal.WriteInt16(fmt, 0, 1);        // WAVE_FORMAT_PCM
        Marshal.WriteInt16(fmt, 2, 1);        // channels
        Marshal.WriteInt32(fmt, 4, 16000);    // sample rate
        Marshal.WriteInt32(fmt, 8, 32000);    // bytes per second
        Marshal.WriteInt16(fmt, 12, 2);       // block align
        Marshal.WriteInt16(fmt, 14, 16);      // bits per sample
        Marshal.WriteInt16(fmt, 16, 0);       // cbSize

        uint flags = AUDCLNT_STREAMFLAGS_LOOPBACK | AUDCLNT_STREAMFLAGS_EVENTCALLBACK |
                     AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY;
        int hr = client.Initialize(0, flags, 200000 /* 20 ms */, 0, fmt, IntPtr.Zero);
        if (hr != 0) return Fail("Initialize 0x" + hr.ToString("X8"), 4);

        IntPtr ev = CreateEvent(IntPtr.Zero, false, false, null);
        hr = client.SetEventHandle(ev);
        if (hr != 0) return Fail("SetEventHandle 0x" + hr.ToString("X8"), 4);

        object svc;
        hr = client.GetService(IID_IAudioCaptureClient, out svc);
        if (hr != 0) return Fail("GetService 0x" + hr.ToString("X8"), 4);
        var capture = (IAudioCaptureClient)svc;

        hr = client.Start();
        if (hr != 0) return Fail("Start 0x" + hr.ToString("X8"), 4);
        Console.Error.WriteLine("capturing pid " + pid);

        // Stop when the parent closes our stdin (or dies).
        bool running = true;
        var watcher = new Thread(() => { try { Console.OpenStandardInput().Read(new byte[1], 0, 1); } catch { } running = false; });
        watcher.IsBackground = true;
        watcher.Start();

        Stream stdout = Console.OpenStandardOutput();
        byte[] buf = new byte[32000];
        try
        {
            while (running)
            {
                WaitForSingleObject(ev, 200);
                uint packet;
                while (capture.GetNextPacketSize(out packet) == 0 && packet > 0)
                {
                    IntPtr data; uint frames, bufFlags; ulong pos, qpc;
                    if (capture.GetBuffer(out data, out frames, out bufFlags, out pos, out qpc) != 0) break;
                    int bytes = (int)frames * 2;
                    if (bytes > buf.Length) buf = new byte[bytes];
                    if ((bufFlags & AUDCLNT_BUFFERFLAGS_SILENT) != 0) Array.Clear(buf, 0, bytes);
                    else Marshal.Copy(data, buf, 0, bytes);
                    capture.ReleaseBuffer(frames);
                    stdout.Write(buf, 0, bytes);
                }
                stdout.Flush();
            }
        }
        catch (IOException) { /* parent went away */ }
        client.Stop();
        return 0;
    }
}

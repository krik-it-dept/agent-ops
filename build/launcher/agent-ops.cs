// agent-ops.exe: the start file of Agent Ops. The program itself is
// agent-ops-app.exe (Electron) beside it.
//
// Electron ends without a message, before any of our code runs, when a value
// that looks like a link (https://..., file.ts:157, "Note: ...") stands before
// another option. So this file keeps the name that agents, hooks and shortcuts
// use, and hands a command (--mistake, --proof, --report, ...) unchanged to the
// command part, which runs in agent-ops-app.exe as plain Node. Any order works,
// and no browser part starts. Everything else opens the window as before.
//
// Built by scripts/release/launcher.mjs with the C# compiler of Windows.
using System;
using System.ComponentModel;
using System.IO;
using System.IO.Pipes;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using Microsoft.Win32.SafeHandles;

[assembly: AssemblyTitle("Agent Ops")]
[assembly: AssemblyProduct("Agent Ops")]

static class AgentOpsStart {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct StartupInfo {
    public int Size;
    public string Reserved, Desktop, Title;
    public int X, Y, XSize, YSize, XChars, YChars, Fill, Flags;
    public short ShowWindow, Reserved2Size;
    public IntPtr Reserved2, StdInput, StdOutput, StdError;
  }
  [StructLayout(LayoutKind.Sequential)]
  struct ProcessInfo {
    public IntPtr Process, Thread;
    public int ProcessId, ThreadId;
  }
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CreateProcessW(string application, StringBuilder commandLine, IntPtr processSecurity, IntPtr threadSecurity, bool inheritHandles, int flags, IntPtr environment, string folder, ref StartupInfo startup, out ProcessInfo process);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
  static extern IntPtr GetCommandLineW();
  [DllImport("kernel32.dll")]
  static extern IntPtr GetStdHandle(int id);
  [DllImport("kernel32.dll")]
  static extern bool SetHandleInformation(IntPtr handle, int mask, int flags);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool GetExitCodeProcess(IntPtr process, out int code);
  [DllImport("kernel32.dll")]
  static extern bool DuplicateHandle(IntPtr fromProcess, IntPtr handle, IntPtr toProcess, IntPtr copy, int access, bool inherit, int options);
  [DllImport("kernel32.dll")]
  static extern bool TerminateProcess(IntPtr process, int code);
  [DllImport("kernel32.dll")]
  static extern bool AttachConsole(int process);
  [DllImport("user32.dll")]
  static extern bool AllowSetForegroundWindow(int process);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  static extern int MessageBoxW(IntPtr owner, string text, string caption, int type);

  // The flags of src/main/command-mode.ts (command-mode.test.ts compares them).
  static readonly string[] Commands = {
    "--report", "--handoff", "--hook", "--mistake", "--proof", "--scorecard", "--suggestions", "--health-check",
  };

  /// A start through an agent-ops: link is never a command, whatever the link holds.
  static bool IsCommand(string[] args) {
    if (args.Length == 0 || args[0] == "--activate" || args[0].StartsWith("agent-ops:", StringComparison.OrdinalIgnoreCase)) return false;
    foreach (string arg in args) if (Array.IndexOf(Commands, arg) >= 0) return true;
    return false;
  }

  /// The command line as it was typed, without the name of this program.
  static string Arguments() {
    string line = Marshal.PtrToStringUni(GetCommandLineW());
    bool quoted = false;
    int at = 0;
    while (at < line.Length && (quoted || (line[at] != ' ' && line[at] != '\t'))) {
      if (line[at] == '"') quoted = !quoted;
      at++;
    }
    return line.Substring(at);
  }

  static bool Usable(IntPtr handle) { return handle != IntPtr.Zero && handle != new IntPtr(-1); }

  static ProcessInfo Start(string app, string line) {
    var startup = new StartupInfo();
    startup.Size = Marshal.SizeOf(typeof(StartupInfo));
    startup.StdInput = GetStdHandle(-10);
    startup.StdOutput = GetStdHandle(-11);
    startup.StdError = GetStdHandle(-12);
    foreach (IntPtr handle in new[] { startup.StdInput, startup.StdOutput, startup.StdError })
      if (Usable(handle)) { SetHandleInformation(handle, 1, 1); startup.Flags = 0x100; } // STARTF_USESTDHANDLES
    ProcessInfo process;
    if (!CreateProcessW(app, new StringBuilder(line), IntPtr.Zero, IntPtr.Zero, true, 0, IntPtr.Zero, null, ref startup, out process))
      throw new Win32Exception(Marshal.GetLastWin32Error());
    return process;
  }

  /// Waits for the exit code that a finished command sends; -1 when it ends without one.
  static int Answer(NamedPipeServerStream done, IAsyncResult connection, IntPtr process) {
    var ended = new ManualResetEvent(false);
    ended.SafeWaitHandle = new SafeWaitHandle(process, false);
    if (WaitHandle.WaitAny(new[] { connection.AsyncWaitHandle, ended }) != 0) return -1;
    try {
      done.EndWaitForConnection(connection);
      return done.ReadByte();
    } catch (IOException) { return -1; }
  }

  static int Main(string[] args) {
    bool command = IsCommand(args);
    try {
      string folder = AppDomain.CurrentDomain.BaseDirectory;
      string app = Path.Combine(folder, "agent-ops-app.exe");
      if (!command) {
        AllowSetForegroundWindow(-1); // the program may bring its window to the front, as if started directly
        Start(app, "\"" + app + "\"" + Arguments());
        return 0;
      }
      // Without a pipe, answer in the console of the caller.
      if (!Usable(GetStdHandle(-11)) || !Usable(GetStdHandle(-12))) AttachConsole(-1);
      Environment.SetEnvironmentVariable("ELECTRON_RUN_AS_NODE", "1");
      Environment.SetEnvironmentVariable("NODE_OPTIONS", null); // the caller's own Node settings
      string script = Path.Combine(folder, "resources", "app.asar", "out", "main", "cli.cjs");
      // The command sends its exit code through this pipe when all is saved and
      // printed. On a busy PC Windows can need seconds more to end the process, and
      // whoever reads our output would wait for that: close its side, then end it.
      string name = "agent-ops-" + Guid.NewGuid().ToString("N");
      Environment.SetEnvironmentVariable("AGENT_OPS_DONE_PIPE", name);
      using (var done = new NamedPipeServerStream(name, PipeDirection.In, 1, PipeTransmissionMode.Byte, PipeOptions.Asynchronous)) {
        IAsyncResult connection = done.BeginWaitForConnection(null, null);
        IntPtr process = Start(app, "\"" + app + "\" \"" + script + "\"" + Arguments()).Process;
        int code = Answer(done, connection, process);
        if (code >= 0) {
          foreach (int id in new[] { -10, -11, -12 }) // inherited handles have the same number there
            if (Usable(GetStdHandle(id))) DuplicateHandle(process, GetStdHandle(id), IntPtr.Zero, IntPtr.Zero, 0, false, 1); // DUPLICATE_CLOSE_SOURCE
          TerminateProcess(process, code);
          return code;
        }
        if (WaitForSingleObject(process, 0xFFFFFFFF) != 0 || !GetExitCodeProcess(process, out code))
          throw new Win32Exception(Marshal.GetLastWin32Error());
        return code;
      }
    } catch (Exception error) {
      if (!command) MessageBoxW(IntPtr.Zero, "Agent Ops could not start. Install it again.\n\n" + error.Message, "Agent Ops", 0x10);
      else Console.Error.WriteLine("Agent Ops: the command could not start, so nothing was saved. " + error.Message);
      return command && Array.IndexOf(args, "--hook") >= 0 ? 0 : 1;
    }
  }
}

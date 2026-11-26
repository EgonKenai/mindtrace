using System;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Threading.Tasks;

// Compiled only by the explicit Windows PowerShell local-test entry.
public sealed class MindTraceV2ProcessResult {
    public int ExitCode = -1;
    public string Failure;
    public string Output;
}
public static class MindTraceV2Process {
    static int Remaining(Stopwatch watch, int total, int phase) {
        return Math.Max(0, Math.Min(phase, total - (int)watch.ElapsedMilliseconds));
    }
    public static bool Wait(Task task, int milliseconds) {
        if (milliseconds <= 0) return task.IsCompleted && !task.IsFaulted && !task.IsCanceled;
        try { return task.Wait(milliseconds) && !task.IsFaulted && !task.IsCanceled; }
        catch { return false; }
    }
    static async Task<string> Drain(StreamReader reader) {
        var text = new StringBuilder(); var buffer = new char[4096]; int read;
        while ((read = await reader.ReadAsync(buffer, 0, buffer.Length).ConfigureAwait(false)) > 0) {
            if (text.Length + read > 2097152) throw new IOException("V2_OUTPUT_LIMIT");
            text.Append(buffer, 0, read);
        }
        return text.ToString();
    }
    public static MindTraceV2ProcessResult Run(ProcessStartInfo info, string input,
        bool capture, bool killTree, int exitMs, int inputMs, int streamMs, int totalMs) {
        var result = new MindTraceV2ProcessResult(); var watch = Stopwatch.StartNew();
        using (var child = new Process()) {
            child.StartInfo = info; info.UseShellExecute = false; info.CreateNoWindow = true;
            info.RedirectStandardInput = true;
            // pg_ctl must not create an output pipe inherited by the long-lived server.
            info.RedirectStandardOutput = capture; info.RedirectStandardError = capture;
            try {
                if (!child.Start()) { result.Failure = "V2_PROCESS_START_FAILED"; return result; }
                Task<string> stdout = capture ? Drain(child.StandardOutput) : null;
                Task<string> stderr = capture ? Drain(child.StandardError) : null;
                if (input != null && !Wait(child.StandardInput.WriteAsync(input), Remaining(watch,totalMs,inputMs))) {
                    result.Failure = "V2_STDIN_TIMEOUT_OR_FAILURE"; return result;
                }
                if (!Wait(child.StandardInput.FlushAsync(), Remaining(watch,totalMs,inputMs))) {
                    result.Failure = "V2_STDIN_TIMEOUT_OR_FAILURE"; return result;
                }
                child.StandardInput.Close();
                if (!child.WaitForExit(Remaining(watch,totalMs,exitMs))) {
                    result.Failure = "V2_PROCESS_EXIT_TIMEOUT"; return result;
                }
                result.ExitCode = child.ExitCode;
                if (capture) {
                    if (!Wait(stdout, Remaining(watch,totalMs,streamMs)) || !Wait(stderr, Remaining(watch,totalMs,streamMs))) {
                        result.Failure = "V2_OUTPUT_TIMEOUT_OR_FAILURE"; return result;
                    }
                    // Result is accessed only after bounded successful completion.
                    result.Output = stdout.Result;
                }
                if (result.ExitCode != 0) result.Failure = "V2_PROCESS_NONZERO";
                return result;
            } catch { result.Failure = "V2_PROCESS_IO_FAILED"; return result; }
            finally {
                input = null;
                try {
                    if (!child.HasExited) {
                        if (killTree) {
                            using (var kill = new Process()) {
                                kill.StartInfo = new ProcessStartInfo(Path.Combine(Environment.GetEnvironmentVariable("SystemRoot"),"System32","taskkill.exe"),"/PID "+child.Id+" /T /F") { UseShellExecute=false, CreateNoWindow=true };
                                kill.Start(); kill.WaitForExit(3000);
                            }
                        } else child.Kill();
                        if (!child.WaitForExit(3000)) result.Failure="V2_CHILD_STOP_UNCONFIRMED";
                    }
                } catch { result.Failure="V2_CHILD_STOP_UNCONFIRMED"; }
            }
        }
    }
}

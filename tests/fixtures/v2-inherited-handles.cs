using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;
public static class OfflineInheritedHandles {
    [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
    struct Startup { public int cb; public string reserved, desktop, title; public int x,y,dx,dy,cx,cy,fill,flags; public short show, reservedSize; public IntPtr reservedBytes,input,output,error; }
    [StructLayout(LayoutKind.Sequential)] struct Info { public IntPtr process,thread; public int pid,tid; }
    [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int id);
    [DllImport("kernel32.dll")] static extern bool SetHandleInformation(IntPtr h,int mask,int flags);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool CreateProcess(string app,System.Text.StringBuilder command,IntPtr pa,IntPtr ta,bool inherit,int flags,IntPtr env,string cwd,ref Startup startup,out Info info);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
    public static int Main(string[] args) {
        if(args.Length>0 && args[0]=="writer") { Thread.Sleep(1500);return 0; }
        var s=new Startup();s.cb=Marshal.SizeOf(typeof(Startup));s.flags=0x100;
        s.input=GetStdHandle(-10);s.output=GetStdHandle(-11);s.error=GetStdHandle(-12);
        SetHandleInformation(s.input,1,1);SetHandleInformation(s.output,1,1);SetHandleInformation(s.error,1,1);
        var self=Process.GetCurrentProcess().MainModule.FileName;
        Info info;if(!CreateProcess(self,new System.Text.StringBuilder("\""+self+"\" writer"),IntPtr.Zero,IntPtr.Zero,true,0x08000000,IntPtr.Zero,null,ref s,out info))return 2;
        CloseHandle(info.thread);CloseHandle(info.process);return 0;
    }
}

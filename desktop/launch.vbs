Option Explicit

Dim fileSystem, shell, desktopDirectory, launcher, exitCode
Set fileSystem = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
desktopDirectory = fileSystem.GetParentFolderName(WScript.ScriptFullName)
launcher = fileSystem.BuildPath(desktopDirectory, "scripts\launch-desktop.mjs")

shell.CurrentDirectory = desktopDirectory
exitCode = shell.Run("node """ & launcher & """", 0, True)
If exitCode = 2 Then
  MsgBox "已有旧版 dda 窗口正在执行任务，未强制中断。请等当前任务结束后关闭窗口，再双击此入口启用最新构建。", vbInformation, "dda"
  WScript.Quit 0
ElseIf exitCode = 3 Then
  MsgBox "检测到已有旧版 dda 窗口正以管理员权限运行，普通权限无法自动关闭替换。请先手动关闭现有的 dda 窗口，再重新双击此入口启动最新构建。", vbInformation, "dda"
  WScript.Quit 0
ElseIf exitCode <> 0 Then
  MsgBox "dda could not start a staged desktop build. Run desktop\launch.cmd for details, or build with: node desktop\scripts\build-controlled.mjs --fast", vbExclamation, "dda"
  WScript.Quit exitCode
End If

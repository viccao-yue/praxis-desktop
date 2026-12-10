Write-Host ""
Write-Host "[错误] 未检测到 Node.js。" -ForegroundColor Red
Write-Host "       请先安装 Node.js 24（版本需不低于 24.9.0），并确保已加入系统环境变量 PATH。"
Write-Host "       安装完成后，重新双击启动脚本即可。"
Write-Host ""
if (-not [Console]::IsInputRedirected -and $env:PRAXIS_NO_PAUSE -ne "1") {
  Write-Host "按任意键关闭窗口..."
  try {
    $null = $Host.UI.RawUI.ReadKey("NoEcho,IncludeKeyDown")
  } catch {
    # 非交互终端直接退出
  }
}

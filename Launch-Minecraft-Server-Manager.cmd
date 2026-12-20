@echo off
cd /d "%~dp0"
if not exist "packages\renderer\dist\index.html" (
  echo Building Minecraft Server Manager...
  call pnpm build
)
start "" /b cmd /c "pnpm --filter @msm/electron start"

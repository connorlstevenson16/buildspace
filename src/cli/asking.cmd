@echo off
rem Antigravity runs this when its state changes and describes that state on the input. All that is looked
rem at is whether a permission question shows. An empty file in this terminal's own folder says so.
rem The full path matters: Windows would look in the project folder first, where an AI can write.
if not exist "%BUILDSPACE_LINK%\" exit /b 0
"%SystemRoot%\System32\findstr.exe" /r /c:"\"tool_confirmation_pending\": *true" >nul 2>nul
if errorlevel 1 goto none
if not exist "%BUILDSPACE_LINK%\asking" type nul > "%BUILDSPACE_LINK%\asking" 2>nul
exit /b 0
:none
if exist "%BUILDSPACE_LINK%\asking" del /q "%BUILDSPACE_LINK%\asking" >nul 2>nul
exit /b 0

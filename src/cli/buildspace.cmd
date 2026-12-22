@echo off
setlocal
set ELECTRON_RUN_AS_NODE=1
"%BUILDSPACE_APP%" "%~dp0buildspace.mjs" %*

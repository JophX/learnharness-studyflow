@echo off
rem Starts the study app and opens Today in Edge. Close this window to stop it.
rem   start-learning.cmd           production build when the code changed and memory allows, else dev mode
rem   start-learning.cmd --dev     always dev mode
rem   start-learning.cmd --build   force a production build
cd /d "%~dp0"

rem The app talks to your Claude CLI login, never to an API key from this shell.
set "CLAUDECODE="
set "ANTHROPIC_API_KEY="

title Study app
node scripts\start-study.mjs %*
if errorlevel 1 pause

@echo off
rem Installs the free local voices for read aloud (Piper) and dictation (Whisper): about 1.1 GB, once.
cd /d "%~dp0"
node scripts\install-voices.mjs %*
pause

@echo off
setlocal
set "ROOT=%~dp0"
set "LAUNCHER=%ROOT%launch_voxmind_desktop.py"
set "VENV_PYTHONW=%ROOT%backend\.venv\Scripts\pythonw.exe"
set "VENV_PYTHON=%ROOT%backend\.venv\Scripts\python.exe"

if exist "%VENV_PYTHONW%" (
    start "" "%VENV_PYTHONW%" "%LAUNCHER%" %*
    exit /b 0
)
if exist "%VENV_PYTHON%" (
    start "" "%VENV_PYTHON%" "%LAUNCHER%" %*
    exit /b 0
)
where pythonw >nul 2>&1
if %errorlevel%==0 (
    start "" pythonw "%LAUNCHER%" %*
    exit /b 0
)
start "" python "%LAUNCHER%" %*
exit /b 0

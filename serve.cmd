@echo off
rem Starts a local web server for this folder and opens the page.
rem Usage: serve.cmd [page]   (default: index.html)
setlocal EnableExtensions
cd /d "%~dp0"
set "PORT=8770"
set "PAGE=%~1"
if "%PAGE%"=="" set "PAGE=index.html"

rem Each candidate is actually run, because "python" can be the
rem Microsoft Store shortcut, which exists but does not run Python.
set "PYEXE="
call :try py.exe
call :try python.exe
for /d %%D in ("%LocalAppData%\Programs\Python\Python3*") do call :try "%%~D\python.exe"
for /d %%D in ("%LocalAppData%\Python\pythoncore-3*") do call :try "%%~D\python.exe"
for /d %%D in ("%ProgramFiles%\Python3*") do call :try "%%~D\python.exe"
call :try "%UserProfile%\anaconda3\python.exe"
call :try "%ProgramData%\anaconda3\python.exe"
if not defined PYEXE goto nopython

call :up
if not errorlevel 1 goto open
start "AHU Digital Twin server" /min "%PYEXE%" -m http.server %PORT% --bind 127.0.0.1

set "N=0"
:wait
call :up
if not errorlevel 1 goto open
set /a N+=1
if %N% geq 15 goto failed
ping -n 2 127.0.0.1 >nul
goto wait

:open
start "" "http://127.0.0.1:%PORT%/%PAGE%"
exit /b 0

:nopython
echo Python 3 was not found. Install it from python.org and try again.
pause
exit /b 1

:failed
echo The server did not start on port %PORT%.
pause
exit /b 1

:try
if defined PYEXE exit /b 0
"%~1" -c "import http.server" >nul 2>&1
if not errorlevel 1 set "PYEXE=%~1"
exit /b 0

:up
"%PYEXE%" -c "import socket;socket.create_connection(('127.0.0.1',%PORT%),1).close()" >nul 2>&1
exit /b %errorlevel%

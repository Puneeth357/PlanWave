@echo off
chcp 65001 >nul
title PLANWEAVE - Launcher (Groq Cloud LLM)
color 0B

echo.
echo  ========================================================
echo  ^|         PLANWEAVE - Semantic Plan Analyzer           ^|
echo  ^|            Powered by Groq Cloud AI                  ^|
echo  ========================================================
echo.

:: --- Check .env and GROQ_API_KEY --------------------------------
echo [1/3] Checking Groq API configuration...
cd /d "%~dp0"
if not exist ".env" (
    echo  WARNING: .env file not found. Creating .env template...
    (
        echo # Groq API Configuration
        echo GROQ_API_KEY=your_groq_api_key_here
        echo GROQ_MODEL=openai/gpt-oss-120b
    ) > .env
    echo  Please open .env and paste your Groq API key!
)

findstr /i /c:"your_groq_api_key_here" ".env" >nul 2>&1
if %errorlevel% equ 0 (
    echo  NOTE: Please replace 'your_groq_api_key_here' in .env with your actual Groq API key.
) else (
    echo  OK: Groq API configuration found in .env.
)
echo.

:: --- Install Python deps ----------------------------------------
echo [2/3] Installing Python dependencies...
pip install -r requirements.txt -q --disable-pip-version-check
if %errorlevel% neq 0 (
    echo  ERROR: Failed to install dependencies.
    pause
    exit /b 1
)
echo  OK: Dependencies ready.
echo.

:: --- Start Flask server -----------------------------------------
echo [3/3] Starting PLANWEAVE server...
echo.
echo  +----------------------------------------+
echo  ^|  Open your browser and go to:          ^|
echo  ^|                                        ^|
echo  ^|      http://localhost:5000             ^|
echo  ^|                                        ^|
echo  ^|  Press Ctrl+C to stop the server.      ^|
echo  +----------------------------------------+
echo.

:: Open browser after a short delay
start /b cmd /c "timeout /t 2 >nul && start http://localhost:5000"

:: Start Flask
python app.py

pause

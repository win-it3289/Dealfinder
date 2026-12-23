# Waits for the Ollama install to finish, then downloads the model DealFinder uses.
$model = "gemma3:4b"
$exe = Join-Path $env:LOCALAPPDATA "Programs\Ollama\ollama.exe"

Write-Host "Waiting for Ollama to finish installing..."
while (-not (Test-Path $exe) -or (Get-Process -Name "OllamaSetup*" -ErrorAction SilentlyContinue)) {
    Start-Sleep -Seconds 20
}

# Make sure the Ollama server is up.
try { Invoke-WebRequest "http://127.0.0.1:11434/api/tags" -UseBasicParsing -TimeoutSec 3 | Out-Null }
catch {
    Write-Host "Starting Ollama..."
    Start-Process $exe -ArgumentList "serve" -WindowStyle Hidden
    Start-Sleep -Seconds 5
}

Write-Host "Downloading $model (about 3.3 GB)..."
& $exe pull $model
if ($LASTEXITCODE -eq 0) { Write-Host "Model ready. Start DealFinder with: npm start" }
else { Write-Host "Model download failed. Re-run: .\setup-model.ps1" }


@echo off
REM SSH tunnel to production PostgreSQL (port 5432 is closed to the public).
REM Keep this window open while working. Close it to disconnect.
REM Local .env: DATABASE_URL=postgresql://postgres:<password>@127.0.0.1:15432/postgres
set HOST=124.222.201.143
set SSH_USER=ubuntu
set KEY=%USERPROFILE%\.ssh\id_ed25519
set LPORT=15432
echo Tunnel: 127.0.0.1:%LPORT% -^> %HOST%:5432  (close this window to disconnect)
ssh -N -o ExitOnForwardFailure=yes -o ServerAliveInterval=30 -o ServerAliveCountMax=3 -i "%KEY%" -L 127.0.0.1:%LPORT%:127.0.0.1:5432 %SSH_USER%@%HOST%
pause

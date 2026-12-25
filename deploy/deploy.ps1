# Copy the code to the server and restart Recall, from Windows. It does what deploy.sh does, with
# only what Windows and Git already have (no rsync here; the server has its own):
#   powershell -ExecutionPolicy Bypass -File deploy\deploy.ps1 root@203.0.113.10
# It sends the last commit, not changes you have yet to commit. On the server it backs up the
# database first, then changes only /opt/recall (see install-release.sh).
param([string]$Target)
$ErrorActionPreference = 'Stop'

# The address goes into a command line, so only a plain USER@HOST is taken.
if ($Target -notmatch '^[A-Za-z0-9_][A-Za-z0-9_.-]*@[A-Za-z0-9][A-Za-z0-9.:-]*$') {
  Write-Host 'Usage: powershell -ExecutionPolicy Bypass -File deploy\deploy.ps1 USER@HOST'
  Write-Host 'For example, with your own server''s address: root@203.0.113.10'
  exit 1
}
foreach ($tool in 'git', 'ssh') {
  if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) {
    Write-Host "This needs $tool, which was not found on this computer."
    exit 1
  }
}

$root = Split-Path -Parent $PSScriptRoot
$bundle = Join-Path ([IO.Path]::GetTempPath()) ('recall-' + [Guid]::NewGuid().ToString('N') + '.tar.gz')
$code = 1
try {
  if (git -C $root status --porcelain --untracked-files=no) {
    Write-Host 'Note: you have changes that are not committed. They are not sent.'
  }
  Write-Host "Sending $(git -C $root log -1 --format='%h %s')"
  # Without autocrlf=false the scripts would reach the server with Windows line endings.
  git -C $root -c core.autocrlf=false -c tar.umask=022 archive --format=tar.gz -o $bundle HEAD
  if ($LASTEXITCODE -ne 0) { throw 'Could not pack the code.' }

  # One connection, so a password is asked for once at most. cmd does the redirection, because
  # PowerShell's own pipe would damage the bundle.
  $remote = 'set -e; d=$(mktemp -d); tar -xzf - -C $d; bash $d/deploy/install-release.sh $d'
  cmd /c "ssh $Target ""$remote"" < ""$bundle"""
  $code = $LASTEXITCODE
}
finally {
  Remove-Item -LiteralPath $bundle -ErrorAction SilentlyContinue
}
if ($code -ne 0) {
  Write-Host "Not deployed: the step above failed (code $code)."
  exit $code
}
Write-Host "Deployed to $Target."
